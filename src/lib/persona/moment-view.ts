import type { MyMoment } from '@/lib/storage/types';

/** 你发的朋友圈最多多少字 */
export const MY_MOMENT_LIMIT = 500;

/** 页面上看到的一条 */
export type MyMomentView = Omit<MyMoment, 'pending' | 'photoNote'>;
