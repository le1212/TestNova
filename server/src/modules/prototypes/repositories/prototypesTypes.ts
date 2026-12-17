/** 原型仓储行类型与列表查询片段。 */
export interface PrototypeListRow {
  id: number;
  project_id: number;
  name: string;
  source_type: string;
  link_url: string;
  version_label: string;
  note: string;
  endpoint_id: number | null;
  endpoint_name: string | null;
  sync_source_path: string;
  sync_status: string;
  synced_at: string | null;
  sync_error: string;
  sync_parent_path: string;
  sync_keyword: string;
  figma_file_key: string;
  figma_node_id: string;
  created_at: string;
  updated_at: string;
  uploader_name: string | null;
  board_count: number;
  link_count: number;
  [key: string]: unknown;
}

export interface PrototypeBoardRow {
  id: number;
  name: string;
  external_guid: string;
  width: number;
  height: number;
  image_path: string;
  thumb_path: string;
  sort_order: number;
}

export interface RequirementDocRow {
  id: number;
  project_id: number;
}

export interface RequirementTargetRow {
  id: number;
  name: string;
  project_id: number;
  raw_content: string | null;
  endpoint_id: number | null;
}

export interface VisionBoardRow {
  id: number;
  name: string;
  image_path: string;
  storage_path: string;
  prototype_name: string;
  prototype_id: number;
}

export interface DraftBoardRow {
  id: number;
  name: string;
  prototype_id: number;
  image_path: string;
  storage_path: string;
  prototype_name: string;
}

export interface BoardBasicRow {
  id: number;
  name: string;
  prototype_id: number;
  project_id: number;
}

export interface RequirementPointRow {
  id: number;
  title: string;
  sort: number;
}

export interface ProjectBoardRow {
  id: number;
  name: string;
  prototype_id: number;
}

export interface RequirementBoardLinkRow {
  id: number;
  requirement_id: number;
  prototype_id: number;
  board_id: number | null;
  board_name: string;
  section_id: string;
  section_title: string;
  drifted: number;
  bound_by_user_id: number | null;
  created_at: string;
  board_name_current: string | null;
  board_width: number | null;
  board_height: number | null;
  board_image_path: string | null;
  board_thumb_path: string | null;
  prototype_name: string;
  pid: number;
  storage_path: string;
  project_id: number;
  requirement_name: string;
  [key: string]: unknown;
}

export interface LinkProjectRow {
  id: number;
  project_id: number;
}

export interface ConsistencyRunRow {
  id: number;
  requirement_id: number;
  project_id: number;
  prototype_id: number | null;
  walk_snapshot: string;
  source_hash: string;
  diffs_json: string;
  warnings_json: string;
  failures_json: string;
  group_count: number;
  board_count: number;
  model: string;
  created_by_user_id: number | null;
  created_at: string;
  [key: string]: unknown;
}

export interface BoardServeRow {
  id: number;
  prototype_id: number;
  name: string;
  image_path: string;
  thumb_path: string;
  storage_path: string;
  project_id: number;
}

export interface SectionRemap {
  from: string;
  to: string;
}

export const LIST_SELECT = `
  SELECT p.id, p.project_id, p.name, p.source_type, p.link_url, p.version_label, p.note,
         p.endpoint_id, e.name AS endpoint_name,
         p.sync_source_path, p.sync_status, p.synced_at, p.sync_error,
         p.sync_parent_path, p.sync_keyword, p.figma_file_key, p.figma_node_id,
         p.created_at, p.updated_at, u.display_name AS uploader_name,
         (SELECT COUNT(*) FROM prototype_boards b WHERE b.prototype_id = p.id) AS board_count,
         (SELECT COUNT(*) FROM requirement_board_links l WHERE l.prototype_id = p.id) AS link_count
  FROM prototypes p
  LEFT JOIN project_endpoints e ON e.id = p.endpoint_id
  LEFT JOIN users u ON u.id = p.uploaded_by_user_id
`;

export const LINK_SELECT = `
  SELECT l.id, l.requirement_id, l.prototype_id, l.board_id, l.board_name, l.section_id, l.section_title,
         l.drifted, l.bound_by_user_id, l.created_at,
         b.name AS board_name_current, b.width AS board_width, b.height AS board_height,
         b.image_path AS board_image_path, b.thumb_path AS board_thumb_path,
         p.name AS prototype_name, p.id AS pid, p.storage_path, p.project_id,
         r.name AS requirement_name
  FROM requirement_board_links l
  LEFT JOIN prototype_boards b ON b.id = l.board_id
  JOIN prototypes p ON p.id = l.prototype_id
  JOIN requirements r ON r.id = l.requirement_id
`;

/* ---------- 原型与画板 ---------- */
