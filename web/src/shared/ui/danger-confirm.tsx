import { cloneElement, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { App as AntApp } from 'antd';
import { ExclamationCircleFilled } from '@ant-design/icons';

type AppModal = ReturnType<typeof AntApp.useApp>['modal'];

export interface DangerConfirmOptions {
  title: ReactNode;
  description?: ReactNode;
  content?: ReactNode;
  okText?: string;
  cancelText?: string;
  onConfirm: () => void | Promise<void>;
}

/** 编程式打开统一危险确认框；供无法包裹子元素的调用方（如下拉菜单项）复用同一体验。 */
export function openDangerConfirm(modal: AppModal, { title, description, content, okText = '删除', cancelText = '取消', onConfirm }: DangerConfirmOptions) {
  modal.confirm({
    icon: null,
    title: (
      <span className="danger-confirm-heading">
        <ExclamationCircleFilled />
        <span className="danger-confirm-heading-text">{title}</span>
      </span>
    ),
    content: content ?? description,
    okText,
    cancelText,
    okType: 'danger',
    onOk: () => onConfirm(),
  });
}

export interface DangerConfirmProps extends DangerConfirmOptions {
  children: ReactElement;
}

/** All destructive actions use the same centered confirmation experience. */
export function DangerConfirm({ children, ...options }: DangerConfirmProps) {
  const { modal } = AntApp.useApp();

  const openConfirm = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    openDangerConfirm(modal, options);
  };

  return cloneElement(children, {
    onClick: openConfirm,
    'aria-haspopup': 'dialog',
  });
}
