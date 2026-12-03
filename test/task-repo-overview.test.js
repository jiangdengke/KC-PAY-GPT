'use strict';

const { buildDailyTrendSeries, calcSuccessRate } = require('../src/db/task-repo');

describe('Overview Center 7-day daily trend series & success rate', () => {
    it('calculates success rate accurately with 1-decimal precision and handles zero settled tasks', () => {
        expect(calcSuccessRate(0, 0)).toBeNull();
        expect(calcSuccessRate(8, 0)).toBe(100);
        expect(calcSuccessRate(7, 1)).toBe(87.5);
        expect(calcSuccessRate(2, 1)).toBe(66.7);
    });
    it('fills missing Beijing-time calendar days with zero and marks today accurately', () => {
        // 2026-12-03 14:30:00 +08:00 === 2026-12-03T06:30:00.000Z
        const nowMs = Date.parse('2026-12-03T06:30:00.000Z');
        const series = buildDailyTrendSeries([
            { day_key: '2026-11-28', success: 3, failed: 0, total: 3 },
            { day_key: '2026-11-30', success: 3, failed: 1, total: 4 },
            { day_key: '2026-12-02', success: 1, failed: 0, total: 1 },
            { day_key: '2026-12-03', success: 1, failed: 0, total: 1 }
        ], nowMs, 7);

        expect(series).toHaveLength(7);
        expect(series.map((d) => d.date)).toEqual([
            '2026-11-27',
            '2026-11-28',
            '2026-11-29',
            '2026-11-30',
            '2026-12-01',
            '2026-12-02',
            '2026-12-03'
        ]);
        expect(series[0]).toEqual({ date: '2026-11-27', label: '11/27', success: 0, failed: 0, total: 0, isToday: false });
        expect(series[1]).toEqual({ date: '2026-11-28', label: '11/28', success: 3, failed: 0, total: 3, isToday: false });
        expect(series[3]).toEqual({ date: '2026-11-30', label: '11/30', success: 3, failed: 1, total: 4, isToday: false });
        expect(series[6]).toEqual({ date: '2026-12-03', label: '12/03', success: 1, failed: 0, total: 1, isToday: true });
    });

    it('handles Beijing midnight crossing (UTC 16:05 is already next day in +08:00)', () => {
        // 2026-12-03T16:05:00Z === 2026-12-04 00:05:00 +08:00
        const nowMs = Date.parse('2026-12-03T16:05:00.000Z');
        const series = buildDailyTrendSeries([
            { day_key: '2026-12-04', success: 2, failed: 0, total: 2 }
        ], nowMs, 7);

        expect(series[6]).toEqual({ date: '2026-12-04', label: '12/04', success: 2, failed: 0, total: 2, isToday: true });
        expect(series[0].date).toBe('2026-11-28');
    });
});
