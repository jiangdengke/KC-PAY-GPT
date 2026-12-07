'use strict';

const { formatTelegramMessage } = require('../src/services/telegram-notify');
const { extractEmailFromSession } = require('../src/utils/session-parser');

describe('telegram task notifications', () => {
    it('includes the account and selected plan in task messages', () => {
        const message = formatTelegramMessage('success', {
            email: 'user@example.com',
            planType: 'pro_20x',
            cdk: 'KC-TEST',
            jobKey: 'job-test',
            message: '第三方代充开通成功'
        });
        expect(message).toContain('账号: user@example.com');
        expect(message).toContain('套餐: ChatGPT Pro 20x');
        expect(message).toContain('CDK: KC-TEST');
    });

    it('formats card_swap_retry as a warning notice instead of final failure', () => {
        const message = formatTelegramMessage('card_swap_retry', {
            email: 'user@example.com',
            planType: 'plus',
            cdk: 'KC-SWAP-1',
            jobKey: 'job-swap-1',
            message: '卡片 ...0370 支付被拒已标记拒卡停用，正在自动切换备用卡重试（第 1/1 次）',
            diagnostic: {
                reason: '银行卡支付未获通过',
                code: 'PAYMENT_DECLINED',
                orderId: 'ord_declined_1',
                status: 'failed',
                pollCount: 4
            }
        });
        expect(message).toContain('⚠️ 卡片被拒，正在自动换卡重试');
        expect(message).not.toContain('❌ 开通失败');
        expect(message).toContain('处理: 卡片 ...0370 支付被拒已标记拒卡停用');
        expect(message).toContain('详情: 银行卡支付未获通过');
        expect(message).toContain('失败代码: PAYMENT_DECLINED');
        expect(message).toContain('订单: ord_declined_1');
    });

    it('extracts email from an object Session payload', () => {
        expect(extractEmailFromSession({
            user: { email: 'plus@example.com' },
            accessToken: 'not-a-jwt'
        })).toBe('plus@example.com');
    });
});
