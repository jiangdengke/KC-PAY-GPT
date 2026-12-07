'use strict';

const {
    runQuery,
    runExecute,
    formatTaskDisplayTime,
    randomJobKeySuffix
} = require('./pool');
const { getTelegramConfig } = require('./config-repo');
const { listActivationManualHolds } = require('./cdk-repo');

function formatAdminTaskLogRow(row) {
    return {
        id: row.job_key,
        jobKey: row.job_key,
        time: formatTaskDisplayTime(row.created_at, row.display_time),
        token: row.token_preview,
        cdk: row.cdk_code || '',
        phone: row.phone,
        message: String(row.message || '').trim(),
        cardLast4: row.card_last4 || '',
        status: row.status,
        progress: Number(row.progress || 0),
        screenshots: [],
        videos: []
    };
}

async function listAdminTaskLogs(limit = 200) {
    const rows = await runQuery(
        `SELECT l.job_key, l.display_time, l.created_at, l.token_preview,
                l.cdk_code, l.phone, l.card_last4,
                l.status, l.message, l.progress, c.type AS cdk_type
         FROM task_logs l
         LEFT JOIN cdk_codes c ON l.cdk_code = c.cdk_code
         WHERE (l.cdk_code IS NULL OR l.cdk_code NOT LIKE 'ADMIN_PRODUCT_GEN:%')
           AND (c.type IS NULL OR c.type = '' OR c.type = '自助')
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT ?`,
        [Math.min(500, Math.max(1, Number(limit) || 200))]
    );
    return rows.map(formatAdminTaskLogRow);
}

async function createTaskLog({ tokenPreview, sessionPayload, cdkCode, phone, cardLast4, status, progress = 0 }) {
    const now = new Date();
    const displayTime = formatTaskDisplayTime(now);
    const jobKey = `${now.getTime()}-${randomJobKeySuffix(12)}`;
    const message = String(status) === 'running' ? '正在开通中' : null;

    await runExecute(
        `INSERT INTO task_logs (job_key, token_preview, session_payload, cdk_code, phone, card_last4, status, message, progress, display_time, raw_output)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
            jobKey,
            String(tokenPreview),
            sessionPayload ? String(sessionPayload) : null,
            cdkCode || null,
            phone || null,
            cardLast4 || null,
            String(status),
            message,
            Number(progress || 0),
            displayTime
        ]
    );

    return { jobKey, displayTime };
}

async function createArchivedAttemptTaskLog({
    jobKey,
    tokenPreview,
    cdkCode,
    phone = null,
    cardLast4 = null,
    status = 'failed',
    message = '',
    progress = 99,
    createdAt = null,
    displayTime = null,
    gptApiOrderId = null,
    gptApiTaskId = null,
    gptApiRaw = null
}) {
    const key = String(jobKey || '').trim();
    if (!key) return null;
    const ts = createdAt ? new Date(createdAt) : new Date();
    const safeTs = Number.isNaN(ts.getTime()) ? new Date() : ts;
    const safeDisplayTime = displayTime || formatTaskDisplayTime(safeTs);

    await runExecute(
        `INSERT IGNORE INTO task_logs (
            job_key, token_preview, session_payload, cdk_code, phone, card_last4,
            status, message, progress, display_time, raw_output,
            gpt_api_order_id, gpt_api_task_id, gpt_api_raw, created_at
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
        [
            key,
            String(tokenPreview || '-'),
            cdkCode || null,
            phone || null,
            cardLast4 || null,
            String(status || 'failed'),
            String(message || '').slice(0, 1000) || null,
            Number(progress || 0),
            safeDisplayTime,
            gptApiOrderId || null,
            gptApiTaskId || null,
            gptApiRaw || null,
            safeTs
        ]
    );
    return { jobKey: key, displayTime: safeDisplayTime };
}

async function getTaskStatus(jobKey) {
    const rows = await runQuery(
        `SELECT status, message, progress, raw_output, cdk_code, phone, card_last4,
                gpt_api_order_id, gpt_api_task_id, gpt_api_raw, gpt_api_topup_code, gpt_api_captcha
         FROM task_logs
         WHERE job_key = ?
         LIMIT 1`,
        [String(jobKey)]
    );
    return rows[0] || null;
}

async function getAdminTaskLogDetail(jobKey) {
    const rows = await runQuery(
        `SELECT job_key, display_time, created_at, updated_at, token_preview, cdk_code, phone, card_last4,
                status, message, progress, raw_output,
                gpt_api_order_id, gpt_api_task_id, gpt_api_topup_code, gpt_api_raw, gpt_api_captcha
         FROM task_logs
         WHERE job_key = ?
         LIMIT 1`,
        [String(jobKey || '').trim()]
    );
    const row = rows[0];
    if (!row) return null;
    return {
        jobKey: row.job_key,
        displayTime: row.display_time,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        tokenPreview: row.token_preview || '',
        cdk: row.cdk_code || '',
        phone: row.phone || '',
        cardLast4: row.card_last4 || '',
        status: row.status || '',
        message: row.message || '',
        progress: Number(row.progress || 0),
        rawOutput: row.raw_output || '',
        gptApiOrderId: row.gpt_api_order_id || '',
        gptApiTaskId: row.gpt_api_task_id || '',
        gptApiTopupCode: row.gpt_api_topup_code || '',
        gptApiRaw: row.gpt_api_raw || '',
        gptApiCaptcha: row.gpt_api_captcha || ''
    };
}

async function getRunningTaskByCdk(cdk) {
    const rows = await runQuery(
        `SELECT job_key, status, message, progress, updated_at
         FROM task_logs
         WHERE cdk_code = ?
           AND status = 'running'
         ORDER BY updated_at DESC, id DESC
         LIMIT 1`,
        [String(cdk)]
    );
    return rows[0] || null;
}

async function getLatestTaskByCdk(cdk) {
    const rows = await runQuery(
        `SELECT job_key, token_preview, session_payload, status, created_at
         FROM task_logs
         WHERE cdk_code = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [String(cdk)]
    );
    return rows[0] || null;
}

async function deleteTaskLogByJobKey(jobKey) {
    const key = String(jobKey || '').trim();
    if (!key) {
        return { deleted: 0 };
    }
    const result = await runExecute('DELETE FROM task_logs WHERE job_key = ? LIMIT 1', [key]);
    return { deleted: Number(result.affectedRows || 0) };
}

async function updateTaskLog(jobKey, {
    status,
    message,
    rawOutput,
    cdkCode,
    phone,
    cardLast4,
    progress,
    sessionPayload,
    gptApiOrderId,
    gptApiTaskId,
    gptApiRaw,
    gptApiTopupCode,
    gptApiCaptcha,
    resetForRetry = false
}) {
    if (resetForRetry) {
        const now = new Date();
        const displayTime = formatTaskDisplayTime(now);
        await runExecute(
            `UPDATE task_logs
             SET status = ?,
                 message = COALESCE(?, message),
                 progress = ?,
                 display_time = ?,
                 created_at = ?,
                 card_last4 = NULL,
                 gpt_api_order_id = NULL,
                 gpt_api_task_id = NULL,
                 gpt_api_raw = NULL,
                 gpt_api_captcha = COALESCE(?, gpt_api_captcha)
             WHERE job_key = ?`,
            [
                String(status),
                message || null,
                progress == null ? 16 : Number(progress),
                displayTime,
                now,
                gptApiCaptcha || null,
                String(jobKey)
            ]
        );
        return;
    }

    await runExecute(
        `UPDATE task_logs
         SET status = ?,
             message = COALESCE(?, message),
             raw_output = COALESCE(?, raw_output),
             progress = GREATEST(progress, COALESCE(?, progress)),
             cdk_code = COALESCE(?, cdk_code),
             phone = COALESCE(?, phone),
             card_last4 = COALESCE(?, card_last4),
             session_payload = COALESCE(?, session_payload),
             gpt_api_order_id = COALESCE(?, gpt_api_order_id),
             gpt_api_task_id = COALESCE(?, gpt_api_task_id),
             gpt_api_raw = COALESCE(?, gpt_api_raw),
             gpt_api_topup_code = COALESCE(?, gpt_api_topup_code),
             gpt_api_captcha = COALESCE(?, gpt_api_captcha)
         WHERE job_key = ?`,
        [
            String(status),
            message || null,
            rawOutput || null,
            progress == null ? null : Number(progress),
            cdkCode || null,
            phone || null,
            cardLast4 || null,
            sessionPayload || null,
            gptApiOrderId || null,
            gptApiTaskId || null,
            gptApiRaw || null,
            gptApiTopupCode || null,
            gptApiCaptcha || null,
            String(jobKey)
        ]
    );
}

async function listSessions(options = {}) {
    const limit = Math.max(1, Math.min(Number(options.limit) || 12, 100));
    const offset = Math.max(0, Number(options.offset) || 0);
    const search = String(options.search || '').trim().slice(0, 120);
    const where = [
        'l.token_preview IS NOT NULL',
        "l.token_preview != ''",
        "(l.cdk_code IS NULL OR l.cdk_code NOT LIKE 'ADMIN_PRODUCT_GEN:%')",
        "(c.type IS NULL OR c.type = '' OR c.type = '自助')"
    ];
    const searchParams = [];
    if (search) {
        const keyword = `%${search}%`;
        where.push('(l.job_key LIKE ? OR l.token_preview LIKE ? OR l.cdk_code LIKE ? OR l.card_last4 LIKE ? OR l.message LIKE ?)');
        searchParams.push(keyword, keyword, keyword, keyword, keyword);
    }
    const whereSql = where.join('\n           AND ');
    const [countRows, rows] = await Promise.all([
        runQuery(
            `SELECT COUNT(*) AS total
             FROM task_logs l
             LEFT JOIN cdk_codes c ON l.cdk_code = c.cdk_code
             WHERE ${whereSql}`,
            searchParams
        ),
        runQuery(
            `SELECT l.job_key, l.display_time, l.token_preview, l.session_payload, l.cdk_code, l.phone, l.card_last4,
                    l.status, l.message, l.progress, l.created_at, l.updated_at
             FROM task_logs l
             LEFT JOIN cdk_codes c ON l.cdk_code = c.cdk_code
             WHERE ${whereSql}
             ORDER BY l.created_at DESC, l.id DESC
             LIMIT ? OFFSET ?`,
            [...searchParams, limit, offset]
        )
    ]);

    const items = rows.map((row) => ({
        job_key: row.job_key,
        time: row.display_time,
        token_preview: row.token_preview,
        has_session: Boolean(row.session_payload),
        cdk_code: row.cdk_code || '',
        card_last4: row.card_last4 || '',
        status: row.status,
        message: row.message || '',
        progress: Number(row.progress || 0),
        created_at: row.created_at
            ? new Date(row.created_at).toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-')
            : null,
        updated_at: row.updated_at
            ? new Date(row.updated_at).toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-')
            : null
    }));

    return {
        items,
        total: Number(countRows[0]?.total || 0),
        limit,
        offset,
        search
    };
}

async function getSessionByJobKey(jobKey) {
    const rows = await runQuery(
        `SELECT job_key, display_time, token_preview, session_payload, cdk_code, card_last4, status, message, progress, created_at, updated_at
         FROM task_logs
         WHERE job_key = ?
         LIMIT 1`,
        [String(jobKey)]
    );
    const row = rows[0];
    if (!row) return null;
    return {
        job_key: row.job_key,
        time: row.display_time,
        token_preview: row.token_preview,
        session_payload: row.session_payload || '',
        cdk_code: row.cdk_code || '',
        card_last4: row.card_last4 || '',
        status: row.status,
        message: row.message || '',
        progress: Number(row.progress || 0),
        created_at: row.created_at,
        updated_at: row.updated_at
    };
}

async function listRecentGptApiOrders(limit = 10) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 10, 50));
    return runQuery(
        `SELECT job_key, cdk_code, status, message, progress, updated_at,
                gpt_api_order_id, gpt_api_task_id, gpt_api_topup_code, gpt_api_raw
         FROM task_logs
         WHERE (gpt_api_order_id IS NOT NULL OR gpt_api_task_id IS NOT NULL)
           AND status = 'failed'
         ORDER BY updated_at DESC, id DESC
         LIMIT ?`,
        [safeLimit]
    );
}

async function cleanupStaleLegacyTasks() {
    const result = await runExecute(
        `UPDATE task_logs
         SET status = 'failed',
             message = '遗留成品任务已自动清理',
             progress = 100,
             updated_at = CURRENT_TIMESTAMP
         WHERE status = 'running'
           AND cdk_code LIKE 'ADMIN_PRODUCT_GEN:%'`
    );
    if (result?.affectedRows > 0) {
        console.log(`🧹 [任务] 已清理 ${result.affectedRows} 条遗留成品 running 任务`);
    }
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function formatBeijingDateKey(utcMs) {
    const bj = new Date(utcMs + BEIJING_OFFSET_MS);
    const y = bj.getUTCFullYear();
    const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
    const d = String(bj.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function calcSuccessRate(success, failed) {
    const ok = Math.max(0, Number(success || 0));
    const bad = Math.max(0, Number(failed || 0));
    const settled = ok + bad;
    if (settled === 0) return null;
    return Math.round((ok / settled) * 1000) / 10;
}

function buildDailyTrendSeries(rows = [], nowMs = Date.now(), days = 7) {
    const safeDays = Math.max(1, Math.min(30, Number(days) || 7));
    const map = new Map();
    for (const row of rows || []) {
        const key = String(row.day_key || row.date || '').trim();
        if (!key) continue;
        map.set(key, {
            success: Number(row.success || 0),
            failed: Number(row.failed || 0),
            total: Number(row.total || 0)
        });
    }
    const dayMs = 24 * 60 * 60 * 1000;
    const series = [];
    for (let offset = safeDays - 1; offset >= 0; offset -= 1) {
        const key = formatBeijingDateKey(nowMs - offset * dayMs);
        const entry = map.get(key) || { success: 0, failed: 0, total: 0 };
        series.push({
            date: key,
            label: key.slice(5).replace('-', '/'),
            success: entry.success,
            failed: entry.failed,
            total: entry.total,
            isToday: offset === 0
        });
    }
    return series;
}

async function getAdminData() {
    const [
        configRows,
        cardRows,
        logRows,
        statsRows,
        dailyTrendRows,
        cdkStatsRows,
        orbitcardCountRows,
        ipCooldownRows,
        manualHoldRows,
        telegram
    ] = await Promise.all([
        runQuery(
            `SELECT config_key, config_value
             FROM app_config
             WHERE config_key IN (?, ?, ?, ?, ?)`,
            ['max_concurrent_activations', 'maintenance_mode', 'maintenance_mode_drain', 'gpt_api_enabled', 'gpt_api_card_source']
        ),
        runQuery(
            `SELECT card_number, card_expiry, card_cvc, usage_count, is_active, status
             FROM card_assets
             ORDER BY sort_order ASC, id ASC`
        ),
        listAdminTaskLogs(200),
        runQuery(
            `SELECT
                COUNT(*) AS total,
                COALESCE(SUM(status = 'success'), 0) AS success,
                COALESCE(SUM(status IN ('failed', 'card_invalid', 'manual', 'retry', 'maintenance')), 0) AS failed,
                COALESCE(SUM(status = 'running'), 0) AS running,
                COALESCE(SUM(DATE(DATE_ADD(created_at, INTERVAL 8 HOUR)) = DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))), 0) AS today_total,
                COALESCE(SUM(status = 'success' AND DATE(DATE_ADD(created_at, INTERVAL 8 HOUR)) = DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))), 0) AS today_success,
                COALESCE(SUM(status IN ('failed', 'card_invalid', 'manual', 'retry', 'maintenance') AND DATE(DATE_ADD(created_at, INTERVAL 8 HOUR)) = DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))), 0) AS today_failed,
                COALESCE(SUM(status = 'success' AND DATE(DATE_ADD(created_at, INTERVAL 8 HOUR)) >= DATE_SUB(DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR)), INTERVAL 6 DAY)), 0) AS last7d_success,
                COALESCE(SUM(status IN ('failed', 'card_invalid', 'manual', 'retry', 'maintenance') AND DATE(DATE_ADD(created_at, INTERVAL 8 HOUR)) >= DATE_SUB(DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR)), INTERVAL 6 DAY)), 0) AS last7d_failed
             FROM task_logs
             WHERE cdk_code IS NULL OR cdk_code NOT LIKE 'ADMIN_PRODUCT_GEN:%'`
        ),
        runQuery(
            `SELECT
                DATE_FORMAT(DATE_ADD(created_at, INTERVAL 8 HOUR), '%Y-%m-%d') AS day_key,
                COUNT(*) AS total,
                COALESCE(SUM(status = 'success'), 0) AS success,
                COALESCE(SUM(status IN ('failed', 'card_invalid', 'manual', 'retry', 'maintenance')), 0) AS failed
             FROM task_logs
             WHERE (cdk_code IS NULL OR cdk_code NOT LIKE 'ADMIN_PRODUCT_GEN:%')
               AND DATE(DATE_ADD(created_at, INTERVAL 8 HOUR)) >= DATE_SUB(DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR)), INTERVAL 6 DAY)
             GROUP BY day_key
             ORDER BY day_key ASC`
        ),
        runQuery(
            `SELECT
                COUNT(*) AS total,
                COALESCE(SUM(used_at IS NOT NULL), 0) AS used_count,
                COALESCE(SUM(used_at IS NULL), 0) AS unused_count,
                COALESCE(SUM(used_at IS NULL AND shipped_at IS NULL), 0) AS unshipped_count,
                COALESCE(SUM(used_at IS NULL AND cooldown_until IS NOT NULL AND cooldown_until > CURRENT_TIMESTAMP), 0) AS cooling_count
             FROM cdk_codes
             WHERE is_active = 1`
        ),
        runQuery(
            `SELECT
                COALESCE(SUM(CASE
                    WHEN status NOT IN ('PROVIDER_DELETED', 'RETIRED', 'CANCELLED')
                     AND in_use = 0
                     AND plan_type IS NOT NULL
                     AND usage_count < max_usage_count
                    THEN 1 ELSE 0 END), 0) AS active_count,
                COALESCE(SUM(CASE
                    WHEN status NOT IN ('PROVIDER_DELETED', 'RETIRED', 'CANCELLED')
                     AND plan_type IS NOT NULL
                     AND usage_count < max_usage_count
                    THEN (max_usage_count - usage_count) ELSE 0 END), 0) AS remaining_slots,
                COALESCE(SUM(CASE
                    WHEN status NOT IN ('PROVIDER_DELETED', 'RETIRED', 'CANCELLED')
                     AND in_use = 1
                    THEN 1 ELSE 0 END), 0) AS in_use_count,
                COALESCE(SUM(CASE
                    WHEN status NOT IN ('PROVIDER_DELETED', 'RETIRED', 'CANCELLED')
                     AND plan_type IS NOT NULL
                     AND usage_count < max_usage_count
                    THEN COALESCE(provider_balance, 0) ELSE 0 END), 0) AS available_balance
             FROM orbitcard_card_usage`
        ),
        runQuery(
            `SELECT COUNT(*) AS cooling_count
             FROM activation_attempt_limits
             WHERE cooldown_until IS NOT NULL
               AND cooldown_until > CURRENT_TIMESTAMP`
        ),
        listActivationManualHolds(200),
        getTelegramConfig()
    ]);

    const stats = statsRows[0] || {};
    const cdkStats = cdkStatsRows[0] || {};
    const orbitStats = orbitcardCountRows[0] || {};
    const ipCooldownStats = ipCooldownRows[0] || {};
    const configMap = Object.fromEntries(configRows.map((row) => [row.config_key, row.config_value]));

    return {
        config: {
            max_concurrent_activations: Math.max(1, Number(configMap.max_concurrent_activations || 1)),
            maintenance_mode: String(configMap.maintenance_mode || '0') === '1',
            maintenance_mode_drain: String(configMap.maintenance_mode_drain || '0') === '1',
            gpt_api_enabled: String(configMap.gpt_api_enabled || '0') === '1',
            card_source: String(configMap.gpt_api_card_source || 'orbitcard').trim().toLowerCase() || 'orbitcard',
            card_pool: cardRows.map((row) => ({
                number: row.card_number,
                expiry: row.card_expiry,
                cvc: row.card_cvc,
                usage_count: Number(row.usage_count || 0),
                is_active: Number(row.is_active || 0),
                status: Number(row.is_active || 0) === 1
                    ? 'normal'
                    : String(row.status || 'invalid').trim() || 'invalid'
            }))
        },
        stats: {
            total: Number(stats.total || 0),
            success: Number(stats.success || 0),
            failed: Number(stats.failed || 0),
            running: Number(stats.running || 0),
            success_rate: calcSuccessRate(stats.success, stats.failed),
            today_total: Number(stats.today_total || 0),
            today_success: Number(stats.today_success || 0),
            today_failed: Number(stats.today_failed || 0),
            today_success_rate: calcSuccessRate(stats.today_success, stats.today_failed),
            last7d_success: Number(stats.last7d_success || 0),
            last7d_failed: Number(stats.last7d_failed || 0),
            last7d_success_rate: calcSuccessRate(stats.last7d_success, stats.last7d_failed),
            cdk_total: Number(cdkStats.total || 0),
            cdk_used: Number(cdkStats.used_count || 0),
            cdk_unused: Number(cdkStats.unused_count || 0),
            cdk_unshipped: Number(cdkStats.unshipped_count || 0),
            cdk_cooling: Number(cdkStats.cooling_count || 0),
            ip_cooling: Number(ipCooldownStats.cooling_count || 0),
            orbitcard_reusable: Number(orbitStats.active_count || 0),
            orbitcard_remaining_slots: Number(orbitStats.remaining_slots || 0),
            orbitcard_in_use: Number(orbitStats.in_use_count || 0),
            orbitcard_available_balance: Number(Number(orbitStats.available_balance || 0).toFixed(2)),
            daily_trend: buildDailyTrendSeries(dailyTrendRows)
        },
        telegram,
        logs: logRows,
        manual_holds: manualHoldRows.map((hold) => ({
            id: Number(hold.id),
            accountEmail: hold.account_email || '',
            planType: hold.plan_type || 'plus',
            failedJobKey: hold.failed_job_key || '',
            cdkCode: hold.cdk_code || '',
            reason: hold.reason || '',
            createdAt: hold.created_at,
            updatedAt: hold.updated_at
        }))
    };
}

module.exports = {
    calcSuccessRate,
    buildDailyTrendSeries,
    listAdminTaskLogs,
    createTaskLog,
    createArchivedAttemptTaskLog,
    getTaskStatus,
    getAdminTaskLogDetail,
    getRunningTaskByCdk,
    getLatestTaskByCdk,
    deleteTaskLogByJobKey,
    updateTaskLog,
    listSessions,
    getSessionByJobKey,
    listRecentGptApiOrders,
    cleanupStaleLegacyTasks,
    getAdminData
};
