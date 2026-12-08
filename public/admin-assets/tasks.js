/* global lucide, authFetch, readJsonResponse, showMessage, showAdminConfirm, escapeHtml, copyText,
   renderStatus, formatPlanLabel, getPlanColors, formatTimeShort, shortenJobKey, getPageItems, renderPagination,
   paginationState, startUptimeTicker, applySystemConfigFromData, updateMaintenanceModeUI, loadCardPoolList, loadCdkList */
/* exported adminDataRefreshPaused, loadData, loadTaskLogs, renderLogTable, deleteAdminTaskLog,
   selectTaskLogQuickStatus, handleTaskLogSearch,
   openTaskLogModal, closeTaskLogModal, loadActivationManualHolds, resolveActivationManualHold,
   updateAdminDataRefreshButton, toggleAdminDataRefresh, startRuntimeLogStream, stopRuntimeLogStream,
   refreshRuntimeLogsManual, clearRuntimeLogs, applyRuntimeLogFilter, copyRuntimeLogs */
'use strict';

const RUNTIME_LOG_TEXT_CAP = 1_200_000;
let runtimeLogPollTimer = null;
let runtimeLogAfter = 0;
let runtimeLogText = '';
let runtimeLogFilterKeyword = '';
let adminDataRefreshPaused = false;
let activationManualHolds = [];
let taskLogStatusFilter = 'all';
let taskLogSearchKeyword = '';

// ─── 运行日志 ───────────────────────────────────────────────────────────────

function formatRuntimeLogTs(ts) {
    try {
        const d = new Date(Number(ts) || 0);
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    } catch (_) {
        return '--:--:--';
    }
}

function formatRuntimeLogLine(entry) {
    const sourceLabels = { task: '任务', server: '服务', system: '系统' };
    const src = sourceLabels[entry.source] || String(entry.source || entry.level || '').slice(0, 8);
    const job = entry.jobKey ? String(entry.jobKey).slice(-8) : '—';
    return `${formatRuntimeLogTs(entry.ts)}  ${job}  ${src}  ${entry.text}`;
}

function renderRuntimeLogView() {
    const pre = document.getElementById('runtime_log_pre');
    if (!pre) return;
    const rawLines = runtimeLogText ? runtimeLogText.split('\n').filter((line) => line.length > 0) : [];
    const keyword = runtimeLogFilterKeyword.trim().toLowerCase();
    const visibleLines = keyword
        ? rawLines.filter((line) => line.toLowerCase().includes(keyword))
        : rawLines;
    pre.textContent = visibleLines.length ? `${visibleLines.join('\n')}\n` : (keyword ? '无匹配日志' : '');
    const countEl = document.getElementById('runtime_log_count');
    if (countEl) {
        countEl.textContent = keyword ? `${visibleLines.length} / ${rawLines.length} 行` : `${rawLines.length} 行`;
    }
    const autoscroll = document.getElementById('runtime_log_autoscroll');
    const wrap = pre.parentElement;
    if (autoscroll?.checked && wrap) wrap.scrollTop = wrap.scrollHeight;
}

function applyRuntimeLogFilter(value) {
    runtimeLogFilterKeyword = String(value || '');
    renderRuntimeLogView();
}

function copyRuntimeLogs() {
    const pre = document.getElementById('runtime_log_pre');
    const content = pre?.textContent?.trim() || '';
    if (!content) {
        showMessage('当前没有可复制的日志', 'warning');
        return;
    }
    copyText(content);
}

function appendRuntimeLogEntries(entries) {
    if (!entries || entries.length === 0) return;
    runtimeLogText += `${entries.map(formatRuntimeLogLine).join('\n')}\n`;
    if (runtimeLogText.length > RUNTIME_LOG_TEXT_CAP) {
        runtimeLogText = runtimeLogText.slice(-Math.floor(RUNTIME_LOG_TEXT_CAP * 0.85));
    }
    renderRuntimeLogView();
}

function stopRuntimeLogStream() {
    if (runtimeLogPollTimer) {
        clearInterval(runtimeLogPollTimer);
        runtimeLogPollTimer = null;
    }
}

async function fetchRuntimeLogsTail() {
    const res = await authFetch('/api/admin/runtime-logs?tail=1&limit=1500');
    const data = await res.json();
    if (!data.success) throw new Error(data.message || '加载失败');
    runtimeLogText = (data.entries || []).map(formatRuntimeLogLine).join('\n');
    if (runtimeLogText) runtimeLogText += '\n';
    runtimeLogAfter = Number(data.nextAfter || 0);
    renderRuntimeLogView();
}

async function fetchRuntimeLogsIncremental() {
    if (document.getElementById('runtime_log_pause')?.checked) return;
    try {
        const res = await authFetch(`/api/admin/runtime-logs?after=${runtimeLogAfter}&limit=1000`);
        const data = await res.json();
        if (!data.success || !data.entries || data.entries.length === 0) {
            if (data.success && data.nextAfter != null) runtimeLogAfter = Number(data.nextAfter);
            return;
        }
        appendRuntimeLogEntries(data.entries);
        runtimeLogAfter = Number(data.nextAfter || runtimeLogAfter);
    } catch (_) { /* ignore */ }
}

function startRuntimeLogStream() {
    stopRuntimeLogStream();
    fetchRuntimeLogsTail().catch(() => { });
    runtimeLogPollTimer = setInterval(() => { fetchRuntimeLogsIncremental(); }, 2000);
}

async function refreshRuntimeLogsManual() {
    try {
        await fetchRuntimeLogsTail();
        showMessage('运行日志已刷新', 'success');
    } catch (error) {
        showMessage(error.message || '刷新失败', 'error');
    }
    lucide.createIcons();
}

async function clearRuntimeLogs() {
    const ok = await showAdminConfirm('确定清空当前内存中的运行日志？（不影响任务管理数据库表）', '清空运行日志');
    if (!ok) return;
    try {
        const res = await authFetch('/api/admin/runtime-logs/clear', { method: 'POST' });
        const data = await res.json();
        if (!data.success) throw new Error(data.message || '清空失败');
        runtimeLogText = '';
        runtimeLogAfter = 0;
        const pre = document.getElementById('runtime_log_pre');
        if (pre) pre.textContent = '';
        await fetchRuntimeLogsTail();
        showMessage(data.message || '已清空', 'success');
    } catch (error) {
        showMessage(error.message || '清空失败', 'error');
    }
    lucide.createIcons();
}

// ─── 任务详情 Modal ──────────────────────────────────────────────────────────

function closeTaskLogModal() {
    const overlay = document.getElementById('task_log_modal_overlay');
    const body = document.getElementById('task_log_modal_body');
    const meta = document.getElementById('task_log_modal_meta');
    if (overlay) overlay.classList.remove('open');
    if (body) body.textContent = '';
    if (meta) meta.textContent = '';
}

function formatTaskDetailJson(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch (_) {
        return text;
    }
}

function parseTaskDetailJson(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    try {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
        return null;
    }
}

function getTaskDetailPayload(task) {
    const raw = parseTaskDetailJson(task.gptApiRaw) || {};
    if (raw.data && typeof raw.data === 'object' && !raw.status && !raw.orderId) {
        return { ...raw.data, ...raw };
    }
    return raw;
}

function formatTaskDetailTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value).slice(0, 19);
    return date.toLocaleTimeString('zh-CN', { hour12: false });
}

function getTaskDetailProviderMessage(payload, entries) {
    const direct = [
        payload._providerMessage,
        payload.providerMessage,
        payload.message,
        payload.failureMessage,
        payload.failureCode
    ];
    for (const value of direct) {
        const text = String(value || '').trim();
        if (text && !['成功', 'ok', 'success', '请求成功', '操作成功'].includes(text.toLowerCase())) return text;
    }
    const providerEntries = (Array.isArray(entries) ? entries : [])
        .filter((entry) => String(entry.text || '').includes('订单查询第'));
    const latest = providerEntries.length ? String(providerEntries[providerEntries.length - 1].text || '') : '';
    const match = latest.match(/，message=(.+)$/);
    return match ? match[1].trim() : '';
}

function buildTaskTimeline(task, runtimeEntries) {
    const entries = (Array.isArray(runtimeEntries) ? runtimeEntries : [])
        .slice()
        .sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
    const payload = getTaskDetailPayload(task);
    const taskStatus = String(task.status || '').toLowerCase();
    const progress = Number(task.progress || 0);
    const orderId = task.gptApiOrderId || payload.orderId || payload.order_id || '-';
    const providerMessage = getTaskDetailProviderMessage(payload, entries);
    const captcha = parseTaskDetailJson(task.gptApiCaptcha) || payload.captcha;
    const sessionEntry = entries.find((entry) => /Session.*(通过|检查)/i.test(String(entry.text || '')));
    const cardEntry = entries.find((entry) => /(Orbitcard|卡池卡|支付方式)/i.test(String(entry.text || '')));
    const orderEntry = entries.find((entry) => /订单已创建|代充提交|order=/i.test(String(entry.text || '')));
    const queryEntries = entries.filter((entry) => /订单查询第/.test(String(entry.text || '')));
    const queryCount = queryEntries.length;
    const queryStatus = String(payload.status || payload.state || payload.order?.status || '-');
    const lastEntry = entries[entries.length - 1];
    const terminal = ['success', 'failed', 'manual', 'maintenance'].includes(taskStatus);
    const finalState = taskStatus === 'success' ? 'done' : taskStatus === 'failed' || taskStatus === 'maintenance' ? 'failed' : taskStatus === 'manual' ? 'warning' : 'current';
    const finalLabel = taskStatus === 'success' ? '已完成' : taskStatus === 'manual' ? '待人工确认' : taskStatus === 'failed' ? '失败' : taskStatus === 'maintenance' ? '维护中' : '进行中';
    const sessionReady = Boolean(sessionEntry || progress >= 10 || orderId !== '-');
    const paymentReady = Boolean(cardEntry || task.cardLast4 || progress >= 20);
    const orderReady = Boolean(orderId !== '-' || orderEntry);
    const steps = [
        {
            title: '已接收开通请求',
            detail: `CDK ${task.cdk || '-'} · ${task.tokenPreview || '未记录账号摘要'}`,
            state: 'done',
            label: '已完成',
            time: task.createdAt || task.displayTime
        },
        {
            title: 'Session 校验',
            detail: sessionEntry ? String(sessionEntry.text || '').replace(/^.*?通过[：:]?\s*/, '已通过：') : (sessionReady ? '已完成格式与有效期检查' : '等待 Session 检查'),
            state: sessionReady ? 'done' : 'current',
            label: sessionReady ? '已完成' : '处理中',
            time: sessionEntry?.ts
        },
        {
            title: '准备支付方式',
            detail: cardEntry ? String(cardEntry.text || '') : (paymentReady ? `已准备卡片 ····${task.cardLast4 || '-'}` : '等待支付方式准备完成'),
            state: paymentReady ? 'done' : 'current',
            label: paymentReady ? '已完成' : '处理中',
            time: cardEntry?.ts
        },
        {
            title: '创建开通订单',
            detail: orderId !== '-' ? `订单号：${orderId}` : (orderEntry ? String(orderEntry.text || '') : '等待创建订单'),
            state: orderReady ? 'done' : 'current',
            label: orderReady ? '已完成' : '处理中',
            time: orderEntry?.ts
        }
    ];
    if (captcha) {
        const captchaStatus = String(captcha.status || '').toLowerCase();
        const captchaDone = ['submitted', 'passed', 'success'].includes(captchaStatus);
        steps.push({
            title: '人机验证',
            detail: captchaDone ? '验证已提交，上游正在确认' : '上游要求完成人机验证',
            state: captchaDone ? 'done' : 'warning',
            label: captchaDone ? '已提交' : '需要处理',
            time: lastEntry?.ts
        });
    }
    steps.push({
        title: '查询订单状态',
        detail: providerMessage ? `上游 message：${providerMessage}` : `已查询 ${queryCount} 次，最后状态：${queryStatus}`,
        state: terminal ? (taskStatus === 'success' ? 'done' : finalState) : 'current',
        label: queryCount > 0 ? `已查询 ${queryCount} 次` : (terminal ? '已返回' : '等待查询'),
        time: lastEntry?.ts
    });
    steps.push({
        title: taskStatus === 'success' ? '开通成功' : taskStatus === 'failed' || taskStatus === 'manual' ? '本次开通未完成' : '等待最终结果',
        detail: task.message || '任务仍在等待上游返回最终状态',
        state: terminal ? finalState : 'current',
        label: terminal ? finalLabel : `${progress}%`,
        time: task.updatedAt || task.createdAt
    });
    return steps;
}

function renderTaskAttemptsSection(attempts) {
    const list = Array.isArray(attempts) ? attempts : [];
    if (!list.length) return '';
    const hasSwap = list.length > 1 || list.some((item) => item.isSwapRetry);
    const title = hasSwap
        ? `用卡与下单尝试记录（共 ${list.length} 次，含自动换卡重试）`
        : `用卡与下单记录（共 ${list.length} 次）`;
    const rows = list.map((item, idx) => {
        const num = Number(item.attemptNumber || idx + 1);
        const st = String(item.status || '').toLowerCase();
        const badgeClass = st === 'success' ? 'status-success' : (st === 'failed' ? 'status-failed' : 'status-running');
        const badgeText = st === 'success' ? '成功' : (st === 'failed' ? '失败' : '处理中');
        const tagText = item.isSwapRetry || num > 1 ? `第 ${num} 次 · 自动换卡重试` : '第 1 次 · 首次下单';
        const cardLabel = item.cardId
            ? `#${item.cardId}${item.cardLast4 ? ` (尾号 ${item.cardLast4})` : ''}`
            : (item.cardLast4 ? `尾号 ${item.cardLast4}` : '未知卡片');
        const timeText = item.createdAt ? formatTaskDetailTime(item.createdAt) : '-';
        const orderText = item.orderId ? `订单 ${item.orderId}` : '未生成订单';
        const msgText = String(item.message || '').trim();
        return `
            <div class="task-attempt-item ${st === 'failed' ? 'is-failed' : (st === 'success' ? 'is-success' : '')}">
                <div class="task-attempt-head">
                    <span class="task-attempt-tag">${escapeHtml(tagText)}</span>
                    <span class="status-badge ${badgeClass}">${badgeText}</span>
                </div>
                <div class="task-attempt-meta">
                    <span>卡片：<code>${escapeHtml(cardLabel)}</code></span>
                    <span>${escapeHtml(orderText)}</span>
                    <span>${escapeHtml(timeText)}</span>
                </div>
                ${msgText ? `<div class="task-attempt-msg">${escapeHtml(msgText)}</div>` : ''}
            </div>`;
    }).join('');
    return `
        <div class="task-attempt-section">
            <div class="task-attempt-title">${escapeHtml(title)}</div>
            <div class="task-attempt-list">${rows}</div>
        </div>`;
}

function formatTaskDetailLog(task, runtimeEntries, attempts) {
    const payload = getTaskDetailPayload(task);
    const account = payload.targetEmail || payload.email || payload.accountEmail || task.tokenPreview || '-';
    const plan = payload.planCode || payload.plan_code || '-';
    const status = String(task.status || '').toLowerCase();
    const statusLabel = status === 'success' ? '成功' : status === 'failed' ? '失败' : status === 'manual' ? '待人工确认' : '处理中';
    const steps = buildTaskTimeline(task, runtimeEntries);
    const timeline = steps.map((step) => `
        <div class="task-log-step ${escapeHtml(step.state)}">
            <span class="task-log-step-dot" aria-hidden="true"></span>
            <div>
                <div class="task-log-step-title">${escapeHtml(step.title)}</div>
                <div class="task-log-step-detail">${escapeHtml(step.detail)}${step.time ? ` · ${escapeHtml(formatTaskDetailTime(step.time))}` : ''}</div>
            </div>
            <span class="task-log-step-status">${escapeHtml(step.label)}</span>
        </div>`).join('');
    const attemptsHtml = renderTaskAttemptsSection(attempts);
    const entries = Array.isArray(runtimeEntries) ? runtimeEntries : [];
    const upstream = formatTaskDetailJson(task.gptApiRaw);
    const captcha = formatTaskDetailJson(task.gptApiCaptcha);
    const diagnostics = entries.map((entry) => {
        const time = entry.ts ? new Date(entry.ts).toLocaleString('zh-CN', { hour12: false }) : '-';
        return `[${time}] [${entry.level || 'log'}] ${entry.text || ''}`;
    }).join('\n');
    const detailBlocks = [
        upstream ? `<details class="task-log-details"><summary>查看上游原始响应</summary><pre>${escapeHtml(upstream)}</pre></details>` : '',
        captcha ? `<details class="task-log-details"><summary>查看人机验证信息</summary><pre>${escapeHtml(captcha)}</pre></details>` : '',
        diagnostics ? `<details class="task-log-details"><summary>查看技术诊断日志（${entries.length} 条）</summary><pre>${escapeHtml(diagnostics)}</pre></details>` : ''
    ].filter(Boolean).join('');
    return `
        <div class="task-log-summary">
            <div class="task-log-summary-card"><span class="task-log-summary-label">账号</span><span class="task-log-summary-value" title="${escapeHtml(account)}">${escapeHtml(account)}</span></div>
            <div class="task-log-summary-card"><span class="task-log-summary-label">套餐</span><span class="task-log-summary-value">${escapeHtml(plan)}</span></div>
            <div class="task-log-summary-card"><span class="task-log-summary-label">状态</span><span class="task-log-summary-value">${escapeHtml(statusLabel)} · ${escapeHtml(String(task.progress || 0))}%</span></div>
            <div class="task-log-summary-card"><span class="task-log-summary-label">订单号</span><span class="task-log-summary-value" title="${escapeHtml(task.gptApiOrderId || payload.orderId || '-')}" >${escapeHtml(task.gptApiOrderId || payload.orderId || '-')}</span></div>
        </div>
        ${attemptsHtml}
        <div class="task-log-timeline">${timeline}</div>
        ${detailBlocks || '<p style="margin:0; color:var(--text-dim);">暂无额外诊断信息</p>'}`;
}

async function openTaskLogModal(jobKey) {
    const key = String(jobKey || '').trim();
    if (!key) return;
    const overlay = document.getElementById('task_log_modal_overlay');
    const body = document.getElementById('task_log_modal_body');
    const meta = document.getElementById('task_log_modal_meta');
    if (!overlay || !body) return;
    closeTaskLogModal();
    overlay.classList.add('open');
    body.innerHTML = '<p style="margin:0; color:var(--text-dim);">加载中...</p>';
    if (meta) meta.textContent = `任务: ${key}`;
    try {
        const res = await authFetch(`/api/admin/task-logs/${encodeURIComponent(key)}`);
        const parsed = await readJsonResponse(res);
        if (!parsed.ok) throw new Error(parsed.message);
        if (!res.ok || !parsed.data.success) throw new Error(parsed.data.message || '加载日志失败');
        const task = parsed.data.task || {};
        if (meta) meta.textContent = `${task.jobKey || key} · ${task.status || '-'} · ${task.progress || 0}%`;
        body.innerHTML = formatTaskDetailLog(task, parsed.data.runtimeEntries, parsed.data.attempts);
    } catch (error) {
        body.innerHTML = `<p style="margin:0; color:var(--error);">${escapeHtml(error.message || '加载日志失败')}</p>`;
    }
}

// ─── 任务表 & 人工确认 & 概览刷新 ────────────────────────────────────────────

function renderActivationManualHolds() {
    const tbody = document.getElementById('activation_manual_hold_body');
    if (!tbody) return;
    if (!activationManualHolds.length) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--text-dim); padding:28px 0;">暂无待人工确认记录</td></tr>';
        return;
    }
    tbody.innerHTML = activationManualHolds.map((hold) => {
        const [planColor, planBg] = getPlanColors(hold.planType || 'plus');
        return `
        <tr>
            <td>${escapeHtml(hold.accountEmail || '账号未返回')}</td>
            <td><span class="status-badge" style="color:${planColor}; background:${planBg}; white-space:nowrap;">${escapeHtml(formatPlanLabel(hold.planType))}</span></td>
            <td><code title="${escapeHtml(hold.failedJobKey || '')}">${escapeHtml(shortenJobKey(hold.failedJobKey || '-'))}</code></td>
            <td><code>${escapeHtml(hold.cdkCode || '-')}</code></td>
            <td style="max-width:320px; white-space:normal;">${escapeHtml(hold.reason || '-')}</td>
            <td style="white-space:nowrap; font-size:12.5px; color:var(--text-dim);">${escapeHtml(formatTimeShort(hold.createdAt))}</td>
            <td style="text-align:center;"><button type="button" class="btn btn-primary" style="padding:5px 10px; font-size:12px;" onclick="resolveActivationManualHold(${Number(hold.id)})">解除</button></td>
        </tr>`;
    }).join('');
    lucide.createIcons();
}

function updateActivationManualHoldCount() {
    const countEl = document.getElementById('manual_hold_count');
    if (!countEl) return;
    const count = activationManualHolds.length;
    countEl.textContent = `待人工确认 ${count}`;
    countEl.style.display = count > 0 ? 'inline-flex' : 'none';
}

async function loadActivationManualHolds(showToast = false) {
    const tbody = document.getElementById('activation_manual_hold_body');
    if (!tbody) return;
    try {
        const res = await authFetch('/api/admin/activation-manual-holds?limit=200');
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '加载人工审核记录失败');
        activationManualHolds = Array.isArray(data.holds) ? data.holds : [];
        renderActivationManualHolds();
        updateActivationManualHoldCount();
        if (showToast) showMessage('人工审核记录已刷新', 'success');
    } catch (error) {
        if (!activationManualHolds.length) {
            tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--error); padding:28px 0;">${escapeHtml(error.message || '加载失败')}</td></tr>`;
        }
        if (showToast) showMessage(error.message || '加载人工审核记录失败', 'error');
    }
    lucide.createIcons();
}

async function resolveActivationManualHold(id) {
    const hold = activationManualHolds.find((item) => Number(item.id) === Number(id));
    const account = hold?.accountEmail || '未知账号';
    const plan = formatPlanLabel(hold?.planType);
    const cdk = hold?.cdkCode || '该卡密';
    const ok = await showAdminConfirm(`确认已处理 ${cdk}（${account} / ${plan}）的失败任务，并允许该卡密重新提交吗？`, '解除人工审核');
    if (!ok) return;
    try {
        const res = await authFetch(`/api/admin/activation-manual-holds/${encodeURIComponent(id)}/resolve`, { method: 'POST' });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '解除失败');
        showMessage(data.message || '人工审核已解除', 'success');
        await loadActivationManualHolds(false);
    } catch (error) {
        showMessage(error.message || '解除人工审核失败', 'error');
    }
}

function selectTaskLogQuickStatus(status) {
    taskLogStatusFilter = status || 'all';
    if (paginationState?.log) paginationState.log.page = 1;
    renderLogTable(window.__adminLogs || []);
}

function handleTaskLogSearch(value) {
    taskLogSearchKeyword = String(value || '');
    if (paginationState?.log) paginationState.log.page = 1;
    renderLogTable(window.__adminLogs || []);
}

function renderTaskLogQuickTabs(allLogs) {
    const container = document.getElementById('task_log_quick_tabs');
    if (!container) return;
    const list = Array.isArray(allLogs) ? allLogs : [];
    const counts = { all: list.length, success: 0, running: 0, failed: 0, manual: 0 };
    for (const item of list) {
        const st = String(item.status || '').toLowerCase();
        if (st === 'success') counts.success += 1;
        else if (st === 'running') counts.running += 1;
        else if (st === 'manual') counts.manual += 1;
        else if (st === 'failed' || st === 'card_invalid' || st === 'maintenance') counts.failed += 1;
    }
    const tabs = [
        { value: 'all', label: '全部', count: counts.all },
        { value: 'success', label: '成功', count: counts.success },
        { value: 'running', label: '进行中', count: counts.running },
        { value: 'failed', label: '失败', count: counts.failed },
        { value: 'manual', label: '需人工', count: counts.manual }
    ];
    const settled = counts.success + counts.failed + counts.manual;
    const rate = settled > 0 ? Math.round((counts.success / settled) * 1000) / 10 : null;
    const rateTone = rate === null ? '' : (rate >= 90 ? 'is-good' : (rate >= 70 ? 'is-warn' : 'is-bad'));
    const ratePill = `<span class="task-success-rate-pill ${rateTone}">成功率 <strong>${rate === null ? '—' : `${rate}%`}</strong>${settled > 0 ? ` (${counts.success}/${settled})` : ''}</span>`;
    container.innerHTML = tabs.map((tab) => {
        const isActive = taskLogStatusFilter === tab.value;
        return `<button type="button" role="tab" aria-selected="${isActive}" class="orbitcard-quick-tab ${isActive ? 'is-active' : ''}" onclick="selectTaskLogQuickStatus('${tab.value}')">
            <span>${tab.label}</span>
            <span class="orbitcard-quick-count">${tab.count}</span>
        </button>`;
    }).join('') + ratePill;
}

function getFilteredTaskLogs(logs) {
    let result = Array.isArray(logs) ? logs : [];
    if (taskLogStatusFilter && taskLogStatusFilter !== 'all') {
        result = result.filter((item) => {
            const st = String(item.status || '').toLowerCase();
            if (taskLogStatusFilter === 'failed') {
                return st === 'failed' || st === 'card_invalid' || st === 'maintenance';
            }
            return st === taskLogStatusFilter;
        });
    }
    const keyword = taskLogSearchKeyword.trim().toLowerCase();
    if (keyword) {
        result = result.filter((item) => (
            String(item.cdk || '').toLowerCase().includes(keyword)
            || String(item.token || '').toLowerCase().includes(keyword)
            || String(item.message || '').toLowerCase().includes(keyword)
            || String(item.id || '').toLowerCase().includes(keyword)
        ));
    }
    return result;
}

function renderLogTable(logs) {
    const tbody = document.getElementById('log_body');
    if (!tbody) return;
    renderTaskLogQuickTabs(logs);
    const filtered = getFilteredTaskLogs(logs);
    const pageData = getPageItems(filtered, 'log');
    if (!pageData.items.length) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color: var(--text-dim); padding: 36px 0;">${(Array.isArray(logs) && logs.length) ? '暂无符合筛选条件的任务记录' : '暂无任务记录'}</td></tr>`;
        renderPagination('log_pagination', 'log', 0);
        return;
    }
    tbody.innerHTML = pageData.items.map((l) => `
        <tr>
            <td style="font-size:12.5px; color:var(--text-dim);">${escapeHtml(l.time || '-')}</td>
            <td><code>${escapeHtml(l.cdk || '-')}</code></td>
            <td style="max-width:168px; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(l.token || '')}"><code>${escapeHtml(l.token || '-')}</code></td>
            <td><div class="task-msg-clamp" title="${escapeHtml(l.message || '')}">${l.message ? escapeHtml(l.message) : '-'}</div></td>
            <td>
                <div style="font-size: 12px; margin-bottom: 3px; font-variant-numeric: tabular-nums;">${Number(l.progress || 0)}%</div>
                <div class="progress-mini-track">
                    <div class="progress-mini-bar ${escapeHtml(l.status)}" style="width: ${Number(l.progress || 0)}%"></div>
                </div>
            </td>
            <td style="text-align:center;">${renderStatus(l.status)}</td>
            <td style="text-align:center">
                <div class="table-action-group">
                    <button type="button" class="btn btn-secondary" style="padding:5px 10px; font-size:12px;" title="查看充值详细日志" data-view-task-log="${escapeHtml(l.id)}"><i data-lucide="scroll-text"></i> 日志</button>
                    <button type="button" class="btn-delete" title="删除此任务记录" data-delete-task="${escapeHtml(l.id)}"><i data-lucide="trash-2"></i></button>
                </div>
            </td>
        </tr>`).join('');
    renderPagination('log_pagination', 'log', pageData.total);
    lucide.createIcons();
}

async function loadTaskLogs(showToast = false) {
    try {
        const res = await authFetch('/api/admin/task-logs');
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || `加载任务失败（${res.status}）`);
        window.__adminLogs = Array.isArray(data.tasks) ? data.tasks : [];
        renderLogTable(window.__adminLogs);
        if (showToast) showMessage('任务列表已刷新', 'success');
    } catch (error) {
        console.error('loadTaskLogs failed', error);
        if (showToast) showMessage(error.message || '加载任务失败', 'error');
    }
    lucide.createIcons();
}

async function deleteAdminTaskLog(jobKey) {
    const key = String(jobKey || '').trim();
    if (!key) return;
    const ok = await showAdminConfirm(`确定删除任务记录「${key}」？`, '删除任务');
    if (!ok) return;
    try {
        const res = await authFetch(`/api/admin/task-logs/${encodeURIComponent(key)}`, { method: 'DELETE' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || `删除失败（${res.status}）`);
        showMessage(data.message || '任务记录已删除', 'success');
        await loadData();
    } catch (e) {
        showMessage(e.message || '删除失败', 'error');
    }
    lucide.createIcons();
}

function updateAdminDataRefreshButton() {
    const btn = document.getElementById('admin_refresh_pause_btn');
    if (!btn) return;
    const paused = adminDataRefreshPaused;
    btn.innerHTML = paused
        ? '<i data-lucide="play"></i><span id="admin_refresh_pause_label">恢复自动刷新</span>'
        : '<i data-lucide="pause"></i><span id="admin_refresh_pause_label">停止自动刷新</span>';
    btn.setAttribute('aria-pressed', String(paused));
    btn.classList.toggle('btn-success', !paused);
    btn.classList.toggle('btn-secondary', paused);
    lucide.createIcons();
}

function toggleAdminDataRefresh() {
    adminDataRefreshPaused = !adminDataRefreshPaused;
    updateAdminDataRefreshButton();
    if (!adminDataRefreshPaused) {
        loadData(false).catch(() => { });
    }
    showMessage(
        adminDataRefreshPaused ? '已停止自动刷新：概览与任务列表不再每 3 秒更新' : '已恢复每 3 秒自动刷新',
        'success'
    );
}

function renderDashboardOverview(data) {
    const stats = data?.stats || {};
    const cfg = data?.config || {};
    const runtime = data?.runtime || {};
    const logs = Array.isArray(data?.logs) ? data.logs : [];
    const manualHolds = Array.isArray(data?.manual_holds) ? data.manual_holds : [];

    const setText = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.innerText = String(text);
    };

    const totalTasks = Number(stats.total || 0);
    const successTasks = Number(stats.success || 0);
    const failedTasks = Number(stats.failed || 0);
    const runningTasks = Number(stats.running || 0);
    const settledTasks = successTasks + failedTasks;
    const formatRate = (value) => (value === null || value === undefined || Number.isNaN(Number(value)) ? '—' : `${Number(value)}%`);
    const successRate = stats.success_rate !== undefined
        ? stats.success_rate
        : (settledTasks > 0 ? Math.round((successTasks / settledTasks) * 1000) / 10 : null);
    const todaySuccess = Number(stats.today_success || 0);
    const todayFailed = Number(stats.today_failed || 0);
    const todayTotal = Number(stats.today_total || 0);
    const todayRate = stats.today_success_rate !== undefined
        ? stats.today_success_rate
        : ((todaySuccess + todayFailed) > 0 ? Math.round((todaySuccess / (todaySuccess + todayFailed)) * 1000) / 10 : null);
    const last7dSuccess = Number(stats.last7d_success || 0);
    const last7dFailed = Number(stats.last7d_failed || 0);
    const last7dRate = stats.last7d_success_rate !== undefined
        ? stats.last7d_success_rate
        : ((last7dSuccess + last7dFailed) > 0 ? Math.round((last7dSuccess / (last7dSuccess + last7dFailed)) * 1000) / 10 : null);
    const activeFg = Number(runtime.active_foreground_jobs || 0);
    const maxFg = Math.max(1, Number(cfg.max_concurrent_activations || 1));

    setText('stat_success', successTasks);
    setText('stat_total_badge', `总 ${totalTasks} 单`);
    setText('stat_task_breakdown', `失败 ${failedTasks} · 进行中 ${runningTasks}`);

    const rateColor = successRate === null
        ? 'var(--text-dim)'
        : (successRate >= 90 ? 'var(--text-main)' : (successRate >= 70 ? 'var(--warning-text)' : 'var(--error-text)'));
    const rateBarColor = successRate === null
        ? 'var(--text-muted)'
        : (successRate >= 90 ? 'var(--success)' : (successRate >= 70 ? 'var(--warning)' : 'var(--error)'));
    const rateEl = document.getElementById('stat_success_rate');
    if (rateEl) {
        rateEl.innerText = formatRate(successRate);
        rateEl.style.color = rateColor;
    }
    const rateBar = document.getElementById('stat_success_rate_bar');
    if (rateBar) {
        rateBar.style.width = `${successRate === null ? 0 : Math.min(100, Math.max(0, Number(successRate)))}%`;
        rateBar.style.background = rateBarColor;
    }
    setText('stat_success_rate_badge', `${successTasks}/${settledTasks}`);
    setText('stat_success_rate_meta', `近 7 天 ${formatRate(last7dRate)} · 今日 ${formatRate(todayRate)}`);

    setText('stat_today_success', todaySuccess);
    setText('stat_last7d_badge', `近 7 天 ${last7dSuccess}`);
    setText('stat_today_breakdown', `今日提交 ${todayTotal} · 并发 ${activeFg}/${maxFg}`);

    const cardSource = String(cfg.card_source || 'orbitcard').toLowerCase();
    const orbitReusable = Number(stats.orbitcard_reusable || 0);
    const orbitSlots = Number(stats.orbitcard_remaining_slots ?? orbitReusable);
    const orbitInUse = Number(stats.orbitcard_in_use || 0);
    const orbitBalance = Number(stats.orbitcard_available_balance || 0);
    const localCards = Array.isArray(cfg.card_pool) ? cfg.card_pool.filter((c) => Number(c.is_active ?? 1) === 1).length : 0;

    const capacityBox = document.getElementById('stat_card_capacity_box');
    const isLowCapacity = cardSource === 'local' ? localCards <= 1 : orbitSlots <= 2;
    if (capacityBox) capacityBox.classList.toggle('stat-card--warn', isLowCapacity);
    if (cardSource === 'local') {
        setText('stat_card_capacity_label', '本地可用银行卡');
        setText('stat_card_capacity', `${localCards} 张`);
        setText('stat_card_capacity_badge', '本地卡池');
        setText('stat_card_capacity_meta', `Orbitcard 可复用 ${orbitReusable} 张 / ${orbitSlots} 次`);
    } else {
        setText('stat_card_capacity_label', 'Plus 可用卡池余量');
        setText('stat_card_capacity', `${orbitSlots} 次`);
        setText('stat_card_capacity_badge', `${orbitReusable} 张可复用`);
        setText('stat_card_capacity_meta', `可用余额 $${orbitBalance.toFixed(2)} · 使用中 ${orbitInUse}`);
    }

    const cdkTotal = Number(stats.cdk_total || 0);
    const cdkUsed = Number(stats.cdk_used || 0);
    const cdkUnused = Number(stats.cdk_unused || 0);
    const cdkUnshipped = Number(stats.cdk_unshipped || 0);
    const cdkCooling = Number(stats.cdk_cooling || 0);
    const ipCooling = Number(stats.ip_cooling || 0);
    const cdkBox = document.getElementById('stat_cdk_box');
    if (cdkBox) cdkBox.classList.toggle('stat-card--warn', cdkTotal > 0 && cdkUnused <= 2);
    setText('stat_cdk_unused', cdkUnused);
    setText('stat_cdk_total_badge', `共 ${cdkTotal} 个`);
    const cdkBar = document.getElementById('stat_cdk_usage_bar');
    if (cdkBar) {
        const usedPct = cdkTotal > 0 ? Math.min(100, Math.round((cdkUsed / cdkTotal) * 100)) : 0;
        cdkBar.style.width = `${usedPct}%`;
    }
    const coolingNote = cdkCooling > 0 ? ` · 冷静中 ${cdkCooling}` : '';
    setText('stat_cdk_breakdown', `已使用 ${cdkUsed} · 未出库 ${cdkUnshipped}${coolingNote}`);

    // Top status & alert pills
    const pillsEl = document.getElementById('dashboard_status_pills');
    if (pillsEl) {
        const pills = [];
        if (cfg.maintenance_mode) {
            pills.push('<button type="button" class="dashboard-pill dashboard-pill--warn" onclick="switchTab(\'config\')"><span class="pill-dot"></span>维护模式中</button>');
        } else if (cfg.gpt_api_enabled === false) {
            pills.push('<button type="button" class="dashboard-pill dashboard-pill--danger" onclick="switchTab(\'config\')"><span class="pill-dot"></span>代充 API 未启用</button>');
        } else {
            pills.push('<button type="button" class="dashboard-pill dashboard-pill--ok" onclick="switchTab(\'config\')"><span class="pill-dot"></span>正常接单中</button>');
        }
        pills.push(`<button type="button" class="dashboard-pill dashboard-pill--neutral" onclick="switchTab('tasks')">前台并发 ${activeFg}/${maxFg}</button>`);
        if (manualHolds.length > 0) {
            pills.push(`<button type="button" class="dashboard-pill dashboard-pill--danger" onclick="switchTab('tasks'); switchAdminSection('task-records', 'holds');">待人工确认 ${manualHolds.length}</button>`);
        }
        const totalCooling = cdkCooling + ipCooling;
        if (totalCooling > 0) {
            pills.push(`<button type="button" class="dashboard-pill dashboard-pill--warn" onclick="switchTab('cdks')">冷静期 ${totalCooling}</button>`);
        }
        if (isLowCapacity) {
            pills.push(`<button type="button" class="dashboard-pill dashboard-pill--warn" onclick="switchTab('cards')">卡池余量偏低（剩 ${cardSource === 'local' ? `${localCards} 张` : `${orbitSlots} 次`}）</button>`);
        }
        pillsEl.innerHTML = pills.join('');
    }

    // 7-day trend bar chart
    const trendEl = document.getElementById('dashboard_trend_chart');
    const trendSummaryEl = document.getElementById('dashboard_trend_summary');
    if (trendEl) {
        const series = Array.isArray(stats.daily_trend) && stats.daily_trend.length > 0
            ? stats.daily_trend
            : [];
        const total7d = series.reduce((sum, item) => sum + Number(item.total || 0), 0);
        const success7d = series.reduce((sum, item) => sum + Number(item.success || 0), 0);
        const rate7d = total7d > 0 ? Math.round((success7d / total7d) * 100) : null;
        if (trendSummaryEl) {
            trendSummaryEl.textContent = total7d > 0
                ? `近 7 日共 ${total7d} 单 · 成功 ${success7d} 单${rate7d !== null ? `（成功率 ${rate7d}%）` : ''}`
                : '近 7 日暂无开通记录';
        }
        if (!series.length) {
            trendEl.innerHTML = '<div class="recent-task-empty">暂无趋势数据</div>';
        } else {
            const maxTotal = Math.max(1, ...series.map((item) => Number(item.success || 0) + Number(item.failed || 0)));
            trendEl.innerHTML = series.map((item) => {
                const s = Number(item.success || 0);
                const f = Number(item.failed || 0);
                const t = s + f;
                const totalPct = t > 0 ? Math.max(10, Math.round((t / maxTotal) * 100)) : 0;
                const sPct = t > 0 ? Math.round((s / t) * 100) : 0;
                const fPct = t > 0 ? 100 - sPct : 0;
                const tooltip = `${item.date}：成功 ${s} / 失败 ${f}`;
                return `
                    <div class="trend-col ${item.isToday ? 'is-today' : ''}" title="${escapeHtml(tooltip)}">
                        <div class="trend-value">${t > 0 ? t : ''}</div>
                        <div class="trend-bar-track">
                            <div class="trend-bar-stack" style="height:${totalPct}%;">
                                ${f > 0 ? `<div class="trend-bar-failed" style="height:${fPct}%;"></div>` : ''}
                                ${s > 0 ? `<div class="trend-bar-success" style="height:${sPct}%;"></div>` : ''}
                            </div>
                        </div>
                        <div class="trend-day">${escapeHtml(item.isToday ? '今日' : item.label)}</div>
                    </div>`;
            }).join('');
        }
    }

    // Recent tasks widget (latest 6)
    const recentEl = document.getElementById('dashboard_recent_tasks');
    if (recentEl) {
        const recent = logs.slice(0, 6);
        if (!recent.length) {
            recentEl.innerHTML = '<div class="recent-task-empty">暂无开通记录</div>';
        } else {
            recentEl.innerHTML = recent.map((item) => {
                const jobKey = escapeHtml(item.id || item.jobKey || '');
                const cdk = escapeHtml(item.cdk || '-');
                const account = escapeHtml(item.token || '-');
                const time = escapeHtml(formatTimeShort(item.time || ''));
                const cardTag = item.cardLast4 ? `<span class="recent-task-card">尾号 ${escapeHtml(item.cardLast4)}</span>` : '';
                return `
                    <button type="button" class="recent-task-item" onclick="openTaskLogModal('${jobKey}')">
                        <div class="recent-task-main">
                            <div class="recent-task-account" title="${account}">${account}</div>
                            <div class="recent-task-sub">
                                <code>${cdk}</code>
                                ${cardTag}
                                <span>${time}</span>
                            </div>
                        </div>
                        <div class="recent-task-right">
                            ${renderStatus(item.status)}
                        </div>
                    </button>`;
            }).join('');
        }
    }
}

async function loadData(isInitial = false) {
    try {
        const res = await authFetch('/api/admin/data');
        const data = await res.json();
        const cpuPct = Math.max(0, Math.min(100, Number(data.runtime?.system?.cpu?.percent || 0)));
        const memPct = Math.max(0, Math.min(100, Number(data.runtime?.system?.memory?.percent || 0)));
        const diskPct = Math.max(0, Math.min(100, Number(data.runtime?.system?.disk?.percent || 0)));
        const cpuEl = document.getElementById('stat_cpu_percent');
        if (cpuEl) cpuEl.innerText = `${cpuPct}%`;
        const cpuMeta = document.getElementById('stat_cpu_meta');
        if (cpuMeta) cpuMeta.innerText = data.runtime?.system?.cpu?.text || '实时 CPU 使用率';
        const meterColorFor = (pct) => (pct >= 90 ? 'var(--error)' : (pct >= 80 ? 'var(--warning)' : ''));
        const cpuBar = document.getElementById('stat_cpu_bar');
        if (cpuBar) {
            cpuBar.style.width = `${cpuPct}%`;
            cpuBar.style.background = meterColorFor(cpuPct);
        }
        const memEl = document.getElementById('stat_memory_percent');
        if (memEl) memEl.innerText = `${memPct}%`;
        const memMeta = document.getElementById('stat_memory_meta');
        if (memMeta) memMeta.innerText = data.runtime?.system?.memory?.text || '0.0G/0.0G';
        const memBar = document.getElementById('stat_memory_bar');
        if (memBar) {
            memBar.style.width = `${memPct}%`;
            memBar.style.background = meterColorFor(memPct);
        }
        const diskEl = document.getElementById('stat_disk_percent');
        if (diskEl) diskEl.innerText = `${diskPct}%`;
        const diskMeta = document.getElementById('stat_disk_meta');
        if (diskMeta) diskMeta.innerText = `${data.runtime?.system?.disk?.usedText || '0.0G'}/${data.runtime?.system?.disk?.totalText || '0.0G'}${data.runtime?.system?.disk?.drive ? ` (${data.runtime.system.disk.drive})` : ''}`;
        const diskBar = document.getElementById('stat_disk_bar');
        if (diskBar) {
            diskBar.style.width = `${diskPct}%`;
            diskBar.style.background = meterColorFor(diskPct);
        }
        const uptimeMeta = document.getElementById('stat_uptime_meta');
        if (uptimeMeta) uptimeMeta.innerText = '持续稳定运行';
        startUptimeTicker(data.runtime?.system?.uptime?.seconds || 0);

        renderDashboardOverview(data);

        if (isInitial) {
            applySystemConfigFromData(data);
            loadCardPoolList();
        }

        window.__adminRuntime = data.runtime || { active_activation_jobs: 0 };
        if (!isInitial) {
            updateMaintenanceModeUI(data.config, window.__adminRuntime);
        }

        window.__adminLogs = data.logs || [];
        renderLogTable(window.__adminLogs);
        activationManualHolds = Array.isArray(data.manual_holds) ? data.manual_holds : [];
        renderActivationManualHolds();
        updateActivationManualHoldCount();

        try {
            await loadCdkList();
        } catch (cdkError) {
            console.error('Failed to load CDK list in loadData', cdkError);
        }

        lucide.createIcons();
    } catch (error) {
        console.error('Failed to load data', error);
    }
}
