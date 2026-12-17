/** 原型画板图片地址：原图/缩略图共用 token 查询参数（img 无法带请求头）。 */
import type { PrototypeBoard } from '../types';

export const boardToken = () => localStorage.getItem('tcm_token') || '';

export function boardImageUrl(prototypeId: number, board: PrototypeBoard, thumb: boolean): string {
  return `/api/prototypes/${prototypeId}/boards/${board.id}/${thumb ? 'thumb' : 'image'}?token=${encodeURIComponent(boardToken())}`;
}
