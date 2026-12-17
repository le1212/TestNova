/** 报告路由入口：页面只装配工作区。 */
import { ReportWorkspace } from '../widgets/report-workspace';
import type { ReportsActionRequest } from '../widgets/report-workspace';

export default function Reports({ actionRequest }: { actionRequest?: ReportsActionRequest | null }) {
  return <ReportWorkspace actionRequest={actionRequest} />;
}
