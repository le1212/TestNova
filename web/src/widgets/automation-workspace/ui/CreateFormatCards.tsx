/** 新建场景的三种格式入口卡片。 */
export default function CreateFormatCards({ onChoose }: { onChoose: (_format: 'steps' | 'script' | 'api') => void }) {
  return (
    <div className="automation-create-cards">
      <button type="button" className="automation-create-card" onClick={() => onChoose('steps')}>
        <strong>步骤编排</strong>
        <span>以表单逐条编排页面操作：打开/点击/输入/断言，无需编写代码，适合功能测试人员维护 WebUI 回归场景。</span>
      </button>
      <button type="button" className="automation-create-card" onClick={() => onChoose('script')}>
        <strong>Playwright 脚本</strong>
        <span>编写 Playwright 脚本驱动浏览器完成复杂场景；支持 Codegen 录制导入、variables.* 与 session.save 登录态复用。</span>
      </button>
      <button type="button" className="automation-create-card" onClick={() => onChoose('api')}>
        <strong>接口流程</strong>
        <span>以 JSON 声明一系列 HTTP 请求步骤与断言，承载接口的批量回归；支持 {'{{变量}}'} 插值，与「接口测试」页共享环境变量。</span>
      </button>
    </div>
  );
}
