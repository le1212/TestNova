/** 前端入口：挂载 React，并注册全局 Provider 和样式。 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import App from './App';
import './global.css';

dayjs.locale('zh-cn');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: '#2e6be6',
          colorInfo: '#2e6be6',
          colorText: '#253143',
          colorTextSecondary: '#5f6d7e',
          colorBorder: '#dfe4ef',
          colorBorderSecondary: '#e7eaf3',
          colorBgLayout: '#edeff5',
          borderRadius: 8,
          borderRadiusSM: 6,
          borderRadiusLG: 14,
          fontSize: 14,
          fontFamily:
            "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
          boxShadow: '0 6px 24px rgba(29, 41, 88, 0.1)',
          boxShadowSecondary: '0 12px 36px rgba(29, 41, 88, 0.14)',
        },
        components: {
          Table: { headerBg: '#f6f8fc', headerColor: '#5f6d7e' },
          Card: { headerBg: 'transparent' },
          Menu: {
            itemBg: 'transparent',
            itemSelectedBg: '#eaf1fe',
            itemSelectedColor: '#2e6be6',
            itemBorderRadius: 10,
            itemHeight: 38,
            itemMarginInline: 0,
            activeBarBorderWidth: 0,
          },
          Segmented: { trackBg: '#e8ebf3', itemSelectedBg: '#ffffff' },
        },
      }}
    >
      <App />
    </ConfigProvider>
  </React.StrictMode>
);
