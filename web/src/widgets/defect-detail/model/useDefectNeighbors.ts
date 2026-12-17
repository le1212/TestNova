/**
 * 队列相邻缺陷导航：数据获取、切换竞态守卫与失败态收口在 model 层，页面只消费结果。
 * 失败不改写成「已到队列边界」——边界与加载失败是两种不同状态（§6 错误要可行动）。
 */
import { useEffect, useState } from 'react';
import { fetchDefectNeighbors } from '../api/defectDetail';

export interface DefectNeighborItem {
  id: number;
  defect_no: string;
  title: string;
}

export interface DefectNeighborsState {
  status: 'loading' | 'ready' | 'failed';
  prev: DefectNeighborItem | null;
  next: DefectNeighborItem | null;
}

const EMPTY: DefectNeighborsState = { status: 'loading', prev: null, next: null };

export function useDefectNeighbors(id: number | string | undefined): DefectNeighborsState {
  const [state, setState] = useState<DefectNeighborsState>(EMPTY);
  useEffect(() => {
    if (!id) return;
    let current = true;
    // 切换缺陷时先清空：避免上一条的 prev/next 在新数据到达前被误点
    setState(EMPTY);
    fetchDefectNeighbors(Number(id))
      .then((data) => {
        if (current) setState({ status: 'ready', prev: data?.prev || null, next: data?.next || null });
      })
      .catch(() => {
        if (current) setState({ status: 'failed', prev: null, next: null });
      });
    return () => { current = false; };
  }, [id]);
  return state;
}
