import { NextResponse } from 'next/server';
import { storageRepo } from '@/lib/storage/repository';

export const dynamic = 'force-dynamic';

/** 列出读取时发现损坏、已改名留存的数据文件（只有文件名，没有内容） */
export async function GET() {
  try {
    return NextResponse.json({ success: true, damaged: await storageRepo.listDamagedFiles() });
  } catch (error) {
    console.error('List damaged files error:', error);
    return NextResponse.json({ success: false, error: '检查数据文件失败' }, { status: 500 });
  }
}
