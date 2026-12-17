/**
 * 用例库与用例详情共用的筛选参数映射。
 *
 * 详情页的「上一条/下一条」必须与用例库筛选后的列表同序，两处各自拼参数迟早会漂移，
 * 因此筛选字段只在这里维护一份。分页参数不在此处理：上下条需要跨页的完整序列。
 */
export function caseFilterQueryParams(filters: Record<string, any> | null | undefined): Record<string, any> {
  const source = filters || {};
  const params: Record<string, any> = {};
  if (source.keyword) params.keyword = source.keyword;
  if (source.module_ids?.length) params.module_ids = source.module_ids.join(',');
  if (source.no_module) params.no_module = '1';
  if (source.business_domain_ids?.length) params.business_domain_ids = source.business_domain_ids.join(',');
  if (source.endpoint_ids?.length) params.endpoint_ids = source.endpoint_ids.join(',');
  if (source.priorities?.length) params.priorities = source.priorities.join(',');
  if (source.types?.length) params.types = source.types.join(',');
  if (source.tags?.length) params.tags = source.tags.join(',');
  if (source.statuses?.length) params.statuses = source.statuses.join(',');
  if (source.authors?.length) params.author_user_ids = source.authors.join(',');
  if (source.exec_status) params.exec_status = source.exec_status;
  if (source.has_requirement) params.has_requirement = source.has_requirement;
  if (source.has_scenario) params.has_scenario = source.has_scenario;
  if (source.scenario_ids?.length) params.scenario_ids = source.scenario_ids.join(',');
  if (source.version_id) params.version_id = source.version_id;
  if (source.round_id) params.round_id = source.round_id;
  return params;
}
