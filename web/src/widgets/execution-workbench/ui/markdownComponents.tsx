/** 备注与执行历史中 markdown 图片统一按鉴权地址渲染。 */
import { Image } from 'antd';
import { authenticatedImageUrl } from '../config/executionWorkbench';

export const markdownComponents = {
  img: ({ src, alt }: { src?: string; alt?: string }) => (
    <Image src={authenticatedImageUrl(src)} alt={alt || '备注图片'} preview={{ mask: '预览' }} />
  ),
};
