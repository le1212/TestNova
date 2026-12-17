-- MySQL 8.0 基线（由 server/scripts/generate-mysql-schema.mjs 从 SQLite 最终结构生成，勿手改）
-- 源库：data\tcm.db
-- 表 154 / 索引 214 / 触发器跳过 21（需按 MySQL 语法单独重写）
-- 部分索引已丢弃 WHERE：idx_ai_chunks_vec_backfill, idx_req_annotation_att_orphan, idx_requirements_code, idx_req_points_code, idx_req_extract_tasks_request_key, idx_backfill_draft_pending, idx_defects_target_fix_date

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

CREATE TABLE IF NOT EXISTS `users` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `username` VARCHAR(512) NOT NULL,
  `password_hash` LONGTEXT NOT NULL,
  `display_name` LONGTEXT,
  `role` LONGTEXT NOT NULL DEFAULT ('member'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `status` LONGTEXT NOT NULL DEFAULT ('active'),
  `session_version` BIGINT NOT NULL DEFAULT 1,
  `last_login_at` LONGTEXT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_users_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `projects` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` LONGTEXT NOT NULL,
  `code` LONGTEXT,
  `description` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('active'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `org_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_projects_org_id` FOREIGN KEY (`org_id`) REFERENCES `organizations` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `modules` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `sort` BIGINT NOT NULL DEFAULT 0,
  `parent_id` BIGINT,
  `code` LONGTEXT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_modules_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_modules_parent_id` FOREIGN KEY (`parent_id`) REFERENCES `modules` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `cases` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `external_id` LONGTEXT,
  `project_id` BIGINT NOT NULL,
  `module_id` BIGINT,
  `title` VARCHAR(512) NOT NULL,
  `priority` LONGTEXT NOT NULL DEFAULT ('P2'),
  `type` LONGTEXT,
  `tags` VARCHAR(381) NOT NULL DEFAULT '[]',
  `precondition` LONGTEXT,
  `steps` LONGTEXT NOT NULL DEFAULT ('[]'),
  `expected` LONGTEXT,
  `author` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('draft'),
  `custom` LONGTEXT NOT NULL DEFAULT ('{}'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `deleted_at` VARCHAR(381),
  `requirement_point_id` BIGINT,
  `endpoint_id` BIGINT,
  `business_domain_id` BIGINT,
  `import_batch_id` BIGINT,
  `author_user_id` BIGINT,
  `generation_task_id` BIGINT,
  `generation_model` LONGTEXT,
  `generation_prompt_version` LONGTEXT,
  `generated_at` LONGTEXT,
  `scenario_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_cases_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_cases_module_id` FOREIGN KEY (`module_id`) REFERENCES `modules` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cases_requirement_point_id` FOREIGN KEY (`requirement_point_id`) REFERENCES `requirement_points` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cases_endpoint_id` FOREIGN KEY (`endpoint_id`) REFERENCES `project_endpoints` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cases_business_domain_id` FOREIGN KEY (`business_domain_id`) REFERENCES `business_domains` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cases_import_batch_id` FOREIGN KEY (`import_batch_id`) REFERENCES `import_batches` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cases_author_user_id` FOREIGN KEY (`author_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cases_scenario_id` FOREIGN KEY (`scenario_id`) REFERENCES `requirement_scenarios` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `versions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `code` LONGTEXT,
  `owner` LONGTEXT,
  `description` LONGTEXT,
  `plan_start` LONGTEXT,
  `plan_end` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('active'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `created_by_user_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_versions_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_versions_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `version_cases` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `version_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `added_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_version_cases_1` (`version_id`, `case_id`),
  CONSTRAINT `fk_version_cases_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_version_cases_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `rounds` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `version_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('running'),
  `created_by` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `scope_endpoints` LONGTEXT NOT NULL DEFAULT ('[]'),
  `close_reason` LONGTEXT,
  `closed_at` LONGTEXT,
  `phase_type` LONGTEXT,
  `goal` LONGTEXT,
  `start_at` LONGTEXT,
  `end_at` LONGTEXT,
  `exit_criteria` LONGTEXT,
  `scope_source` LONGTEXT NOT NULL DEFAULT ('version'),
  `regression_of_defect_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_rounds_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_rounds_regression_of_defect_id` FOREIGN KEY (`regression_of_defect_id`) REFERENCES `defects` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `exec_records` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `case_id` BIGINT NOT NULL,
  `version_id` BIGINT,
  `round_id` BIGINT,
  `executor` VARCHAR(512),
  `executed_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `result` LONGTEXT NOT NULL,
  `duration_ms` BIGINT NOT NULL DEFAULT 0,
  `note` LONGTEXT,
  `snapshot` LONGTEXT NOT NULL DEFAULT ('{}'),
  `attachments` LONGTEXT NOT NULL DEFAULT ('[]'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `defect_url` LONGTEXT,
  `defect_id` BIGINT,
  `execution_mode` LONGTEXT NOT NULL DEFAULT ('manual'),
  `automation_run_id` BIGINT,
  `status_detail` LONGTEXT,
  `artifacts` LONGTEXT NOT NULL DEFAULT ('[]'),
  `endpoint_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_exec_records_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_exec_records_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_exec_records_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_exec_records_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_exec_records_automation_run_id` FOREIGN KEY (`automation_run_id`) REFERENCES `automation_runs` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_exec_records_endpoint_id` FOREIGN KEY (`endpoint_id`) REFERENCES `project_endpoints` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `skills` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` LONGTEXT NOT NULL,
  `description` LONGTEXT,
  `content` LONGTEXT NOT NULL,
  `scope` LONGTEXT NOT NULL DEFAULT ('global'),
  `project_id` BIGINT,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `mcp_configs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` LONGTEXT NOT NULL,
  `url` LONGTEXT NOT NULL,
  `headers` LONGTEXT NOT NULL DEFAULT ('{}'),
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `transport_type` LONGTEXT NOT NULL DEFAULT ('http'),
  `command` LONGTEXT,
  `args` LONGTEXT,
  `updated_at` LONGTEXT,
  `env` LONGTEXT NOT NULL DEFAULT ('{}'),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `filter_views` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `filters` LONGTEXT NOT NULL DEFAULT ('{}'),
  `scope` LONGTEXT NOT NULL DEFAULT ('private'),
  `created_by` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `owner_user_id` BIGINT,
  `entity` LONGTEXT NOT NULL DEFAULT ('cases'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_filter_views_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_filter_views_owner_user_id` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `settings` (
  `key` VARCHAR(512),
  `value` LONGTEXT,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `audit_logs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user` LONGTEXT,
  `action` LONGTEXT NOT NULL,
  `target` LONGTEXT,
  `detail` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_memory` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT,
  `content` LONGTEXT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `owner_user_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_ai_memory_owner_user_id` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_todos` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT,
  `content` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `sort` BIGINT NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `owner_user_id` BIGINT,
  `kind` LONGTEXT NOT NULL DEFAULT ('step'),
  `ref` LONGTEXT,
  `updated_by` LONGTEXT NOT NULL DEFAULT ('ai'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_ai_todos_owner_user_id` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `api_cases` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `method` LONGTEXT NOT NULL DEFAULT ('GET'),
  `url` LONGTEXT NOT NULL,
  `headers` LONGTEXT NOT NULL DEFAULT ('[]'),
  `body` LONGTEXT NOT NULL DEFAULT (''),
  `body_type` LONGTEXT NOT NULL DEFAULT ('none'),
  `description` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `assertions` LONGTEXT NOT NULL DEFAULT ('[]'),
  `folder` VARCHAR(512) NOT NULL DEFAULT '',
  `scripts` LONGTEXT NOT NULL DEFAULT (''),
  `definition_id` BIGINT,
  `definition_hash` LONGTEXT NOT NULL DEFAULT (''),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_api_cases_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_api_cases_definition_id` FOREIGN KEY (`definition_id`) REFERENCES `api_definitions` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirements` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `version` LONGTEXT,
  `description` LONGTEXT,
  `source_file` LONGTEXT,
  `created_by` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `raw_content` LONGTEXT,
  `endpoint_id` BIGINT,
  `code` VARCHAR(512),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_requirements_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirements_endpoint_id` FOREIGN KEY (`endpoint_id`) REFERENCES `project_endpoints` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_points` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `requirement_id` BIGINT NOT NULL,
  `title` LONGTEXT NOT NULL,
  `description` LONGTEXT,
  `priority` LONGTEXT NOT NULL DEFAULT ('P2'),
  `category` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('open'),
  `sort` BIGINT NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `endpoint_id` BIGINT,
  `business_domain_id` BIGINT,
  `code` VARCHAR(512),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_requirement_points_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_points_endpoint_id` FOREIGN KEY (`endpoint_id`) REFERENCES `project_endpoints` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_requirement_points_business_domain_id` FOREIGN KEY (`business_domain_id`) REFERENCES `business_domains` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `req_comments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `point_id` BIGINT NOT NULL,
  `author` LONGTEXT,
  `content` LONGTEXT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_req_comments_point_id` FOREIGN KEY (`point_id`) REFERENCES `requirement_points` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `test_points` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `requirement_id` BIGINT,
  `title` LONGTEXT NOT NULL,
  `category` LONGTEXT,
  `detail` LONGTEXT,
  `source` LONGTEXT NOT NULL DEFAULT ('ai'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `requirement_point_id` BIGINT,
  `merged_from` LONGTEXT,
  `prototype_board_id` BIGINT,
  `priority` LONGTEXT,
  `technique` LONGTEXT,
  `precondition` LONGTEXT,
  `method` LONGTEXT,
  `test_data` LONGTEXT,
  `expected` LONGTEXT,
  `source_excerpt` LONGTEXT,
  `source_ref` LONGTEXT,
  `quality_status` LONGTEXT NOT NULL DEFAULT ('unknown'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_test_points_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_test_points_requirement_point_id` FOREIGN KEY (`requirement_point_id`) REFERENCES `requirement_points` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_test_points_prototype_board_id` FOREIGN KEY (`prototype_board_id`) REFERENCES `prototype_boards` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_tasks` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT,
  `created_by` LONGTEXT,
  `name` LONGTEXT NOT NULL,
  `type` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('running'),
  `output` LONGTEXT NOT NULL DEFAULT (''),
  `error` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `finished_at` LONGTEXT,
  `owner_user_id` BIGINT,
  `profile` LONGTEXT NOT NULL DEFAULT ('general'),
  `meta_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_ai_tasks_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ai_tasks_owner_user_id` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_chunks` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `source_type` VARCHAR(512) NOT NULL,
  `source_id` BIGINT,
  `source_key` VARCHAR(512) NOT NULL,
  `title` VARCHAR(190) NOT NULL DEFAULT '',
  `content` LONGTEXT NOT NULL,
  `chunk_index` BIGINT NOT NULL DEFAULT 0,
  `content_hash` VARCHAR(190) NOT NULL,
  `embedding` LONGTEXT,
  `embedding_model` VARCHAR(190),
  `embedding_status` VARCHAR(190) NOT NULL DEFAULT 'pending',
  `embedding_error` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `embedding_vec` LONGBLOB,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_ai_chunks_source_key` (`source_key`),
  CONSTRAINT `fk_ai_chunks_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_vector_jobs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('queued'),
  `total` BIGINT NOT NULL DEFAULT 0,
  `completed` BIGINT NOT NULL DEFAULT 0,
  `error` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `finished_at` LONGTEXT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_ai_vector_jobs_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `skill_files` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `skill_id` BIGINT NOT NULL,
  `path` VARCHAR(512) NOT NULL,
  `content` LONGTEXT NOT NULL,
  `content_type` LONGTEXT NOT NULL DEFAULT ('text/plain'),
  `size` BIGINT NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_skill_files_1` (`skill_id`, `path`),
  CONSTRAINT `fk_skill_files_skill_id` FOREIGN KEY (`skill_id`) REFERENCES `skills` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `mcp_capabilities` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `mcp_id` BIGINT NOT NULL,
  `tools_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `prompts_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `resources_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `status` LONGTEXT NOT NULL DEFAULT ('unknown'),
  `error` LONGTEXT,
  `refreshed_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_mcp_capabilities_1` (`mcp_id`),
  CONSTRAINT `fk_mcp_capabilities_mcp_id` FOREIGN KEY (`mcp_id`) REFERENCES `mcp_configs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `reports` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `version_id` BIGINT,
  `round_id` BIGINT,
  `name` LONGTEXT NOT NULL,
  `summary` LONGTEXT,
  `content` LONGTEXT NOT NULL,
  `created_by` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_reports_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_reports_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_reports_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `round_cases` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `round_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `sort` BIGINT NOT NULL DEFAULT 0,
  `snapshot` LONGTEXT NOT NULL DEFAULT ('{}'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_round_cases_1` (`round_id`, `case_id`),
  CONSTRAINT `fk_round_cases_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_round_cases_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_work_tasks` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `created_by` LONGTEXT,
  `title` LONGTEXT NOT NULL,
  `mode` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('running'),
  `artifact_summary` LONGTEXT,
  `memory_summary` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `finished_at` LONGTEXT,
  `artifact_data` LONGTEXT NOT NULL DEFAULT ('{}'),
  `owner_user_id` BIGINT,
  `context_state` LONGTEXT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_ai_work_tasks_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ai_work_tasks_owner_user_id` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_work_messages` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `task_id` BIGINT NOT NULL,
  `role` LONGTEXT NOT NULL,
  `content` LONGTEXT NOT NULL DEFAULT (''),
  `tool_calls` LONGTEXT NOT NULL DEFAULT ('[]'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `attachments` LONGTEXT NOT NULL DEFAULT ('[]'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_ai_work_messages_task_id` FOREIGN KEY (`task_id`) REFERENCES `ai_work_tasks` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `version_members` (
  `version_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `added_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`version_id`, `user_id`),
  CONSTRAINT `fk_version_members_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_version_members_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_version_members_added_by_user_id` FOREIGN KEY (`added_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `version_case_assignments` (
  `version_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `assignee_user_id` BIGINT NOT NULL,
  `assigned_by_user_id` BIGINT,
  `assigned_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`version_id`, `case_id`),
  CONSTRAINT `fk_version_case_assignments_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_version_case_assignments_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_version_case_assignments_assignee_user_id` FOREIGN KEY (`assignee_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_version_case_assignments_assigned_by_user_id` FOREIGN KEY (`assigned_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_insights` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `case_id` BIGINT NOT NULL,
  `project_id` BIGINT NOT NULL,
  `content_hash` VARCHAR(512) NOT NULL,
  `result_json` LONGTEXT NOT NULL,
  `model` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_case_insights_1` (`case_id`, `content_hash`),
  CONSTRAINT `fk_case_insights_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_insights_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_insights_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_insight_users` (
  `insight_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `first_seen_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_seen_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`insight_id`, `user_id`),
  CONSTRAINT `fk_case_insight_users_insight_id` FOREIGN KEY (`insight_id`) REFERENCES `case_insights` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_insight_users_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_point_ai_analysis` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `requirement_id` BIGINT NOT NULL,
  `requirement_point_id` BIGINT NOT NULL,
  `code` VARCHAR(512) NOT NULL,
  `analysis_type` LONGTEXT NOT NULL DEFAULT ('requirement_point_analysis'),
  `category` LONGTEXT NOT NULL DEFAULT ('ai_requirement_point'),
  `schema_version` BIGINT NOT NULL DEFAULT 1,
  `source_hash` VARCHAR(512) NOT NULL,
  `content_json` LONGTEXT NOT NULL,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `status` VARCHAR(381) NOT NULL DEFAULT 'completed',
  `last_error` LONGTEXT,
  `attempts` BIGINT NOT NULL DEFAULT 0,
  `locked_at` LONGTEXT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_requirement_point_ai_analysis_requirement_point_id` (`requirement_point_id`),
  UNIQUE KEY `uk_requirement_point_ai_analysis_code` (`code`),
  CONSTRAINT `fk_requirement_point_ai_analysis_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_point_ai_analysis_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_point_ai_analysis_requirement_point_id` FOREIGN KEY (`requirement_point_id`) REFERENCES `requirement_points` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_point_ai_analysis_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_ai_optimizations` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `request_key` VARCHAR(512) NOT NULL,
  `project_id` BIGINT NOT NULL,
  `case_id` BIGINT,
  `input_hash` VARCHAR(380) NOT NULL,
  `source_hash` VARCHAR(380) NOT NULL,
  `result_json` LONGTEXT NOT NULL,
  `model` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_case_ai_optimizations_request_key` (`request_key`),
  CONSTRAINT `fk_case_ai_optimizations_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_ai_optimizations_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_ai_optimizations_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defects` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `defect_no` VARCHAR(512) NOT NULL,
  `title` LONGTEXT NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `severity` LONGTEXT NOT NULL DEFAULT ('medium'),
  `priority` LONGTEXT NOT NULL DEFAULT ('P2'),
  `status` VARCHAR(381) NOT NULL DEFAULT 'new',
  `defect_type` LONGTEXT NOT NULL DEFAULT ('functional'),
  `environment` LONGTEXT,
  `reporter_user_id` BIGINT,
  `assignee_user_id` BIGINT,
  `resolver_user_id` BIGINT,
  `resolution` LONGTEXT,
  `source` LONGTEXT NOT NULL DEFAULT ('manual'),
  `snapshot` LONGTEXT NOT NULL DEFAULT ('{}'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `resolved_at` LONGTEXT,
  `verifier_user_id` BIGINT,
  `found_in_version_id` BIGINT,
  `fixed_in_version_id` BIGINT,
  `target_fix_date` VARCHAR(381),
  `resolution_type` LONGTEXT,
  `duplicate_of_defect_id` BIGINT,
  `labels` LONGTEXT NOT NULL DEFAULT ('[]'),
  `verification_note` LONGTEXT,
  `verified_at` LONGTEXT,
  `first_response_at` LONGTEXT,
  `in_progress_at` LONGTEXT,
  `verification_cycle` BIGINT NOT NULL DEFAULT 0,
  `reopened_at` LONGTEXT,
  `reopen_reason` LONGTEXT,
  `sla_paused_seconds` BIGINT NOT NULL DEFAULT 0,
  `sla_paused_at` LONGTEXT,
  `deleted_at` LONGTEXT,
  `external_no` VARCHAR(512),
  `import_batch_id` BIGINT,
  `custom_fields` LONGTEXT NOT NULL DEFAULT ('{}'),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_defects_defect_no` (`defect_no`),
  CONSTRAINT `fk_defects_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defects_reporter_user_id` FOREIGN KEY (`reporter_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_defects_assignee_user_id` FOREIGN KEY (`assignee_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_defects_resolver_user_id` FOREIGN KEY (`resolver_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_defects_verifier_user_id` FOREIGN KEY (`verifier_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_defects_found_in_version_id` FOREIGN KEY (`found_in_version_id`) REFERENCES `versions` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_defects_fixed_in_version_id` FOREIGN KEY (`fixed_in_version_id`) REFERENCES `versions` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_defects_duplicate_of_defect_id` FOREIGN KEY (`duplicate_of_defect_id`) REFERENCES `defects` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_defects_import_batch_id` FOREIGN KEY (`import_batch_id`) REFERENCES `import_batches` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_cases` (
  `defect_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `relation_type` LONGTEXT NOT NULL DEFAULT ('found_by'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`defect_id`, `case_id`),
  CONSTRAINT `fk_defect_cases_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_cases_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_exec_records` (
  `defect_id` BIGINT NOT NULL,
  `exec_record_id` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`defect_id`, `exec_record_id`),
  CONSTRAINT `fk_defect_exec_records_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_exec_records_exec_record_id` FOREIGN KEY (`exec_record_id`) REFERENCES `exec_records` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_requirements` (
  `defect_id` BIGINT NOT NULL,
  `requirement_id` BIGINT,
  `requirement_point_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_defect_requirements_1` (`defect_id`, `requirement_id`, `requirement_point_id`),
  CONSTRAINT `fk_defect_requirements_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_requirements_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_requirements_requirement_point_id` FOREIGN KEY (`requirement_point_id`) REFERENCES `requirement_points` (`id`) ON DELETE CASCADE,
  CHECK (requirement_id IS NOT NULL OR requirement_point_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_versions` (
  `defect_id` BIGINT NOT NULL,
  `version_id` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`defect_id`, `version_id`),
  CONSTRAINT `fk_defect_versions_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_versions_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_comments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `defect_id` BIGINT NOT NULL,
  `user_id` BIGINT,
  `content` LONGTEXT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `attachments` LONGTEXT NOT NULL DEFAULT ('[]'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_defect_comments_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_comments_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_events` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `defect_id` BIGINT NOT NULL,
  `user_id` BIGINT,
  `action` LONGTEXT NOT NULL,
  `before_json` LONGTEXT,
  `after_json` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_defect_events_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_events_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_ai_suggestions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `defect_id` BIGINT,
  `project_id` BIGINT NOT NULL,
  `suggestion_type` LONGTEXT NOT NULL,
  `input_snapshot` LONGTEXT NOT NULL DEFAULT ('{}'),
  `output_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `model` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('draft'),
  `applied_by_user_id` BIGINT,
  `applied_at` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_defect_ai_suggestions_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_ai_suggestions_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_ai_suggestions_applied_by_user_id` FOREIGN KEY (`applied_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_defect_ai_suggestions_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_shares` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `defect_id` BIGINT NOT NULL,
  `token_hash` VARCHAR(512) NOT NULL,
  `expires_at` LONGTEXT,
  `password_hash` LONGTEXT,
  `permission` LONGTEXT NOT NULL DEFAULT ('read'),
  `revoked_at` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_defect_shares_token_hash` (`token_hash`),
  CONSTRAINT `fk_defect_shares_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_shares_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_watchers` (
  `defect_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`defect_id`, `user_id`),
  CONSTRAINT `fk_defect_watchers_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_watchers_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `notifications` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT NOT NULL,
  `project_id` BIGINT,
  `defect_id` BIGINT,
  `type` LONGTEXT NOT NULL,
  `title` LONGTEXT NOT NULL,
  `content` LONGTEXT NOT NULL DEFAULT (''),
  `read_at` VARCHAR(382),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `case_id` BIGINT,
  `requirement_id` BIGINT,
  `automation_run_id` BIGINT,
  `case_task_id` BIGINT,
  `annotation_id` BIGINT,
  `version_id` BIGINT,
  `round_id` BIGINT,
  `review_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_notifications_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_notifications_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_notifications_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_notifications_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_notifications_annotation_id` FOREIGN KEY (`annotation_id`) REFERENCES `requirement_annotations` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_notifications_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_notifications_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_notifications_review_id` FOREIGN KEY (`review_id`) REFERENCES `case_reviews` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_templates` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `defect_type` LONGTEXT,
  `fields` LONGTEXT NOT NULL DEFAULT ('{}'),
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `custom_fields` LONGTEXT NOT NULL DEFAULT ('[]'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_defect_templates_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_templates_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `project_endpoints` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `endpoint_key` VARCHAR(512) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `sort` BIGINT NOT NULL DEFAULT 0,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_project_endpoints_1` (`project_id`, `endpoint_key`),
  CONSTRAINT `fk_project_endpoints_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `business_domains` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` VARCHAR(512) NOT NULL,
  `code` LONGTEXT,
  `endpoint_id` BIGINT,
  `sort` BIGINT NOT NULL DEFAULT 0,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_business_domains_1` (`project_id`, `name`),
  CONSTRAINT `fk_business_domains_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_business_domains_endpoint_id` FOREIGN KEY (`endpoint_id`) REFERENCES `project_endpoints` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_runs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `round_id` BIGINT,
  `trigger_type` LONGTEXT NOT NULL DEFAULT ('single') CHECK(trigger_type IN ('single','batch')),
  `status` LONGTEXT NOT NULL DEFAULT ('queued') CHECK(status IN ('queued','running','completed','failed','cancelled')),
  `continue_on_failure` BIGINT NOT NULL DEFAULT 1,
  `total_count` BIGINT NOT NULL DEFAULT 0,
  `passed_count` BIGINT NOT NULL DEFAULT 0,
  `failed_count` BIGINT NOT NULL DEFAULT 0,
  `error_count` BIGINT NOT NULL DEFAULT 0,
  `started_at` LONGTEXT,
  `finished_at` LONGTEXT,
  `created_by` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `trigger_source` LONGTEXT NOT NULL DEFAULT ('manual'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_automation_runs_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_runs_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_environments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` VARCHAR(512) NOT NULL,
  `variables` LONGTEXT NOT NULL DEFAULT ('{}'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `base_url` LONGTEXT NOT NULL DEFAULT (''),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_automation_environments_1` (`project_id`, `name`),
  CONSTRAINT `fk_automation_environments_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `version` BIGINT,
  `name` LONGTEXT NOT NULL,
  `applied_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `checksum` LONGTEXT,
  `checksum_scheme` LONGTEXT,
  PRIMARY KEY (`version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `api_history` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `case_id` BIGINT,
  `name` LONGTEXT,
  `method` LONGTEXT NOT NULL,
  `url` LONGTEXT NOT NULL,
  `status` BIGINT,
  `duration_ms` BIGINT NOT NULL DEFAULT 0,
  `response_size` BIGINT NOT NULL DEFAULT 0,
  `response_preview` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `result` LONGTEXT,
  `assertion_summary` LONGTEXT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_api_history_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_api_history_case_id` FOREIGN KEY (`case_id`) REFERENCES `api_cases` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `execution_drafts` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `round_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `note` LONGTEXT NOT NULL DEFAULT (''),
  `defect_url` LONGTEXT NOT NULL DEFAULT (''),
  `actual_result` LONGTEXT NOT NULL DEFAULT (''),
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `defect_id` BIGINT,
  `attachments` LONGTEXT NOT NULL DEFAULT ('[]'),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_execution_drafts_1` (`round_id`, `case_id`, `user_id`),
  CONSTRAINT `fk_execution_drafts_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_drafts_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_drafts_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_drafts_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `execution_events` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `round_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `record_id` BIGINT,
  `event_type` LONGTEXT NOT NULL,
  `before_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `after_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `actor_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `endpoint_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_execution_events_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_events_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_events_record_id` FOREIGN KEY (`record_id`) REFERENCES `exec_records` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_execution_events_actor_user_id` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_execution_events_endpoint_id` FOREIGN KEY (`endpoint_id`) REFERENCES `project_endpoints` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `execution_attachments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `round_id` BIGINT,
  `case_id` BIGINT,
  `record_id` BIGINT,
  `temp_token` VARCHAR(512) NOT NULL,
  `storage_key` VARCHAR(512) NOT NULL,
  `filename` LONGTEXT NOT NULL,
  `mime` LONGTEXT NOT NULL DEFAULT ('application/octet-stream'),
  `size` BIGINT NOT NULL DEFAULT 0,
  `created_by_user_id` BIGINT,
  `bound_at` VARCHAR(254),
  `deleted_at` VARCHAR(254),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_execution_attachments_temp_token` (`temp_token`),
  UNIQUE KEY `uk_execution_attachments_storage_key` (`storage_key`),
  CONSTRAINT `fk_execution_attachments_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_attachments_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_attachments_record_id` FOREIGN KEY (`record_id`) REFERENCES `exec_records` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_execution_attachments_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_run_policy_snapshots` (
  `run_id` BIGINT,
  `round_id` BIGINT,
  `policy` LONGTEXT NOT NULL DEFAULT ('suggestion'),
  `policy_version` BIGINT NOT NULL DEFAULT 1,
  `environment` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `environment_base_url` LONGTEXT NOT NULL DEFAULT (''),
  `environment_variables` LONGTEXT NOT NULL DEFAULT (''),
  PRIMARY KEY (`run_id`),
  CONSTRAINT `fk_automation_run_policy_snapshots_run_id` FOREIGN KEY (`run_id`) REFERENCES `automation_runs` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_run_policy_snapshots_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `permissions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(512) NOT NULL,
  `resource` LONGTEXT NOT NULL,
  `action` LONGTEXT NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `scope` LONGTEXT NOT NULL DEFAULT ('project'),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_permissions_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `roles` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(382) NOT NULL,
  `code` VARCHAR(512) NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `scope` VARCHAR(382) NOT NULL DEFAULT 'project',
  `is_builtin` BIGINT NOT NULL DEFAULT 0,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_roles_code` (`code`),
  UNIQUE KEY `uk_roles_2` (`name`, `scope`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `role_permissions` (
  `role_id` BIGINT NOT NULL,
  `permission_id` BIGINT NOT NULL,
  PRIMARY KEY (`role_id`, `permission_id`),
  CONSTRAINT `fk_role_permissions_role_id` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_role_permissions_permission_id` FOREIGN KEY (`permission_id`) REFERENCES `permissions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `user_role_assignments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT NOT NULL,
  `role_id` BIGINT NOT NULL,
  `scope_type` VARCHAR(512) NOT NULL DEFAULT 'project',
  `scope_id` BIGINT,
  `granted_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_role_assignments_1` (`user_id`, `role_id`, `scope_type`, `scope_id`),
  CONSTRAINT `fk_user_role_assignments_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_user_role_assignments_role_id` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_user_role_assignments_granted_by_user_id` FOREIGN KEY (`granted_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `project_members` (
  `project_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `role_id` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`project_id`, `user_id`, `role_id`),
  CONSTRAINT `fk_project_members_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_project_members_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_project_members_role_id` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `iterations` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('planned'),
  `start_date` LONGTEXT,
  `end_date` LONGTEXT,
  `owner_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_iterations_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_iterations_owner_user_id` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `dev_tasks` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `iteration_id` BIGINT,
  `requirement_id` BIGINT,
  `defect_id` BIGINT,
  `title` LONGTEXT NOT NULL,
  `task_type` LONGTEXT NOT NULL DEFAULT ('development'),
  `priority` LONGTEXT NOT NULL DEFAULT ('P2'),
  `status` VARCHAR(512) NOT NULL DEFAULT 'todo',
  `assignee_user_id` BIGINT,
  `estimate_hours` DOUBLE,
  `result` LONGTEXT NOT NULL DEFAULT (''),
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `requirement_point_id` BIGINT,
  `endpoint_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_dev_tasks_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_dev_tasks_iteration_id` FOREIGN KEY (`iteration_id`) REFERENCES `iterations` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_dev_tasks_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_dev_tasks_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_dev_tasks_assignee_user_id` FOREIGN KEY (`assignee_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_dev_tasks_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_dev_tasks_requirement_point_id` FOREIGN KEY (`requirement_point_id`) REFERENCES `requirement_points` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_dev_tasks_endpoint_id` FOREIGN KEY (`endpoint_id`) REFERENCES `project_endpoints` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `releases` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `version_id` BIGINT,
  `name` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('planned'),
  `gate_snapshot` LONGTEXT NOT NULL DEFAULT ('{}'),
  `approved_by_user_id` BIGINT,
  `approved_at` LONGTEXT,
  `rollback_plan` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_releases_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_releases_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_releases_approved_by_user_id` FOREIGN KEY (`approved_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_node_assignments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `defect_id` BIGINT NOT NULL,
  `from_status` LONGTEXT,
  `to_status` VARCHAR(381) NOT NULL,
  `assigned_by_user_id` BIGINT,
  `assigned_to_user_id` BIGINT,
  `input_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `entered_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `completed_at` VARCHAR(381),
  `completion_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_defect_node_assignments_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_node_assignments_assigned_by_user_id` FOREIGN KEY (`assigned_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_defect_node_assignments_assigned_to_user_id` FOREIGN KEY (`assigned_to_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `project_automation_settings` (
  `project_id` BIGINT,
  `retry_count` BIGINT NOT NULL DEFAULT 1 CHECK(retry_count BETWEEN 0 AND 3),
  `updated_by_user_id` BIGINT,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `parallel_workers` BIGINT NOT NULL DEFAULT 1,
  `session_name` LONGTEXT,
  PRIMARY KEY (`project_id`),
  CONSTRAINT `fk_project_automation_settings_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_project_automation_settings_updated_by_user_id` FOREIGN KEY (`updated_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_comments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `case_id` BIGINT NOT NULL,
  `user_id` BIGINT,
  `user_name` LONGTEXT NOT NULL DEFAULT (''),
  `content` LONGTEXT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_case_comments_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_comments_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_action_logs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `case_id` BIGINT NOT NULL,
  `user_id` BIGINT,
  `user_name` LONGTEXT NOT NULL DEFAULT (''),
  `action` LONGTEXT NOT NULL,
  `summary` LONGTEXT NOT NULL DEFAULT (''),
  `changes` LONGTEXT NOT NULL DEFAULT ('[]'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_case_action_logs_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_action_logs_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_endpoints` (
  `case_id` BIGINT NOT NULL,
  `endpoint_id` BIGINT NOT NULL,
  PRIMARY KEY (`case_id`, `endpoint_id`),
  CONSTRAINT `fk_case_endpoints_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_endpoints_endpoint_id` FOREIGN KEY (`endpoint_id`) REFERENCES `project_endpoints` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `round_case_execution` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `round_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `endpoint_id` BIGINT,
  `result` LONGTEXT NOT NULL DEFAULT ('unexecuted'),
  `source` LONGTEXT NOT NULL DEFAULT ('manual'),
  `executor_user_id` BIGINT,
  `actual_result` LONGTEXT NOT NULL DEFAULT (''),
  `reason` LONGTEXT NOT NULL DEFAULT (''),
  `defect_id` BIGINT,
  `latest_record_id` BIGINT,
  `version_no` BIGINT NOT NULL DEFAULT 0,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_round_case_execution_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_round_case_execution_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_round_case_execution_endpoint_id` FOREIGN KEY (`endpoint_id`) REFERENCES `project_endpoints` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_round_case_execution_executor_user_id` FOREIGN KEY (`executor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_round_case_execution_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_round_case_execution_latest_record_id` FOREIGN KEY (`latest_record_id`) REFERENCES `exec_records` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `defect_attachments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `defect_id` BIGINT NOT NULL,
  `storage_key` VARCHAR(512) NOT NULL,
  `filename` LONGTEXT NOT NULL,
  `mime` LONGTEXT,
  `size` BIGINT,
  `uploaded_by_user_id` BIGINT,
  `created_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_defect_attachments_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_defect_attachments_uploaded_by_user_id` FOREIGN KEY (`uploaded_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `test_point_reviews` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `requirement_id` BIGINT NOT NULL,
  `content_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `source_hash` LONGTEXT NOT NULL DEFAULT (''),
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_test_point_reviews_1` (`requirement_id`),
  CONSTRAINT `fk_test_point_reviews_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_test_point_reviews_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_sessions` (
  `project_id` BIGINT NOT NULL,
  `name` VARCHAR(512) NOT NULL,
  `storage_state` LONGTEXT NOT NULL DEFAULT (''),
  `origins_count` BIGINT NOT NULL DEFAULT 0,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_automation_sessions_1` (`project_id`, `name`),
  CONSTRAINT `fk_automation_sessions_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_sessions_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_scenarios` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `requirement_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `kind` LONGTEXT NOT NULL DEFAULT ('main'),
  `description` LONGTEXT,
  `sort` BIGINT NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_requirement_scenarios_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_scenario_items` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `scenario_id` BIGINT NOT NULL,
  `requirement_point_id` BIGINT,
  `label` LONGTEXT NOT NULL DEFAULT (''),
  `position` BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_requirement_scenario_items_scenario_id` FOREIGN KEY (`scenario_id`) REFERENCES `requirement_scenarios` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_scenario_items_requirement_point_id` FOREIGN KEY (`requirement_point_id`) REFERENCES `requirement_points` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_attachments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `owner_user_id` BIGINT NOT NULL,
  `project_id` BIGINT,
  `task_id` BIGINT,
  `storage_key` LONGTEXT NOT NULL,
  `original_name` LONGTEXT NOT NULL DEFAULT (''),
  `mime` LONGTEXT NOT NULL DEFAULT ('image/png'),
  `size` BIGINT NOT NULL DEFAULT 0,
  `width` BIGINT,
  `height` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_ai_attachments_owner_user_id` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ai_attachments_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ai_attachments_task_id` FOREIGN KEY (`task_id`) REFERENCES `ai_work_tasks` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_annotations` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `requirement_id` BIGINT NOT NULL,
  `section_id` VARCHAR(512) NOT NULL,
  `section_title` LONGTEXT NOT NULL DEFAULT (''),
  `quote` LONGTEXT NOT NULL,
  `prefix` LONGTEXT NOT NULL DEFAULT (''),
  `suffix` LONGTEXT NOT NULL DEFAULT (''),
  `start_offset` BIGINT NOT NULL DEFAULT 0,
  `end_offset` BIGINT NOT NULL DEFAULT 0,
  `color` LONGTEXT NOT NULL DEFAULT ('yellow'),
  `note` LONGTEXT NOT NULL DEFAULT (''),
  `status` LONGTEXT NOT NULL DEFAULT ('open'),
  `user_id` BIGINT,
  `created_by` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_requirement_annotations_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_annotations_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_annotation_comments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `annotation_id` BIGINT NOT NULL,
  `user_id` BIGINT,
  `author` LONGTEXT NOT NULL DEFAULT (''),
  `content` LONGTEXT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `reply_to_id` BIGINT,
  `mentions` LONGTEXT NOT NULL DEFAULT ('[]'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_requirement_annotation_comments_annotation_id` FOREIGN KEY (`annotation_id`) REFERENCES `requirement_annotations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_annotation_comments_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_requirement_annotation_comments_reply_to_id` FOREIGN KEY (`reply_to_id`) REFERENCES `requirement_annotation_comments` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_chunk_dirty` (
  `project_id` BIGINT NOT NULL,
  `source_type` VARCHAR(512) NOT NULL,
  `source_id` BIGINT NOT NULL,
  PRIMARY KEY (`project_id`, `source_type`, `source_id`),
  CONSTRAINT `fk_ai_chunk_dirty_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_annotation_attachments` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `annotation_id` BIGINT,
  `comment_id` BIGINT,
  `storage_key` LONGTEXT NOT NULL,
  `original_name` LONGTEXT NOT NULL DEFAULT (''),
  `mime` LONGTEXT NOT NULL DEFAULT (''),
  `size` BIGINT NOT NULL DEFAULT 0,
  `user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_requirement_annotation_attachments_annotation_id` FOREIGN KEY (`annotation_id`) REFERENCES `requirement_annotations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_annotation_attachments_comment_id` FOREIGN KEY (`comment_id`) REFERENCES `requirement_annotation_comments` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_annotation_attachments_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `import_sessions` (
  `id` VARCHAR(512),
  `project_id` BIGINT NOT NULL,
  `created_by` BIGINT,
  `filename` LONGTEXT NOT NULL,
  `format` LONGTEXT NOT NULL,
  `total_rows` BIGINT NOT NULL DEFAULT 0,
  `raw_rows` LONGTEXT NOT NULL DEFAULT ('[]'),
  `suggested_mapping` LONGTEXT NOT NULL DEFAULT ('{}'),
  `sheet_info` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at` VARCHAR(512) NOT NULL,
  `kind` LONGTEXT NOT NULL DEFAULT ('case'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_import_sessions_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_import_sessions_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `import_batches` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `session_id` LONGTEXT,
  `filename` LONGTEXT NOT NULL,
  `total` BIGINT NOT NULL DEFAULT 0,
  `inserted` BIGINT NOT NULL DEFAULT 0,
  `updated` BIGINT NOT NULL DEFAULT 0,
  `skipped` BIGINT NOT NULL DEFAULT 0,
  `failed` BIGINT NOT NULL DEFAULT 0,
  `mapping` LONGTEXT,
  `undo_data` LONGTEXT,
  `created_by` BIGINT,
  `created_by_name` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `kind` LONGTEXT NOT NULL DEFAULT ('case'),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_import_batches_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_import_batches_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `api_case_folders` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `folder` VARCHAR(512) NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_api_case_folders_1` (`project_id`, `folder`),
  CONSTRAINT `fk_api_case_folders_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `version_risks` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `version_id` BIGINT NOT NULL,
  `title` LONGTEXT NOT NULL,
  `level` LONGTEXT NOT NULL DEFAULT ('medium'),
  `status` VARCHAR(512) NOT NULL DEFAULT 'open',
  `mitigation` LONGTEXT,
  `owner` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_version_risks_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_version_risks_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_extraction_tasks` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `requirement_id` BIGINT NOT NULL,
  `created_by_user_id` BIGINT,
  `status` LONGTEXT NOT NULL DEFAULT ('running'),
  `scope_json` LONGTEXT,
  `result_json` LONGTEXT,
  `failures_json` LONGTEXT,
  `error` LONGTEXT,
  `consumed_at` LONGTEXT,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `finished_at` LONGTEXT,
  `kind` VARCHAR(380) NOT NULL DEFAULT 'points',
  `preview_json` LONGTEXT,
  `progress_json` LONGTEXT,
  `request_key` VARCHAR(512),
  `origin` VARCHAR(380),
  `model` LONGTEXT,
  `prompt_version` LONGTEXT,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_structure_cache` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `requirement_id` BIGINT NOT NULL,
  `content_hash` VARCHAR(512) NOT NULL,
  `prompt_version` BIGINT NOT NULL,
  `points` LONGTEXT NOT NULL,
  `warnings` LONGTEXT NOT NULL DEFAULT ('[]'),
  `shard_count` BIGINT NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_requirement_structure_cache_1` (`requirement_id`, `content_hash`, `prompt_version`),
  CONSTRAINT `fk_requirement_structure_cache_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_fixplan_cache` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `requirement_id` BIGINT NOT NULL,
  `content_hash` VARCHAR(380) NOT NULL,
  `points_hash` VARCHAR(380) NOT NULL,
  `plan_version` BIGINT NOT NULL,
  `ops` LONGTEXT NOT NULL,
  `summary` LONGTEXT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_requirement_fixplan_cache_1` (`requirement_id`, `content_hash`, `points_hash`, `plan_version`),
  CONSTRAINT `fk_requirement_fixplan_cache_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_point_polish` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `requirement_id` BIGINT NOT NULL,
  `requirement_point_id` BIGINT NOT NULL,
  `source_hash` VARCHAR(512) NOT NULL,
  `prompt_version` BIGINT NOT NULL DEFAULT 1,
  `content_json` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('completed'),
  `last_error` LONGTEXT,
  `attempts` BIGINT NOT NULL DEFAULT 0,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_requirement_point_polish_requirement_point_id` (`requirement_point_id`),
  CONSTRAINT `fk_requirement_point_polish_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_point_polish_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_point_polish_requirement_point_id` FOREIGN KEY (`requirement_point_id`) REFERENCES `requirement_points` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_point_polish_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `bot_messages` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `direction` LONGTEXT NOT NULL,
  `chat_type` LONGTEXT NOT NULL,
  `chat_id` VARCHAR(512) NOT NULL,
  `sender_wxid` LONGTEXT NOT NULL DEFAULT (''),
  `sender_name` LONGTEXT NOT NULL DEFAULT (''),
  `project_id` BIGINT,
  `kind` LONGTEXT NOT NULL DEFAULT ('qa'),
  `content` LONGTEXT NOT NULL DEFAULT (''),
  `status` LONGTEXT NOT NULL DEFAULT ('ok'),
  `detail` LONGTEXT NOT NULL DEFAULT (''),
  `latency_ms` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `channel` VARCHAR(512) NOT NULL DEFAULT 'wechat',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `feishu_bindings` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `scope` LONGTEXT NOT NULL DEFAULT ('project'),
  `project_id` BIGINT,
  `chat_type` LONGTEXT NOT NULL DEFAULT ('group'),
  `chat_id` VARCHAR(512) NOT NULL,
  `chat_name` LONGTEXT NOT NULL DEFAULT (''),
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `ai_qa_enabled` BIGINT NOT NULL DEFAULT 1,
  `from_event_id` BIGINT NOT NULL DEFAULT 0,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_feishu_bindings_chat_id` (`chat_id`),
  CONSTRAINT `fk_feishu_bindings_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_feishu_bindings_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `feishu_binding_projects` (
  `binding_id` BIGINT NOT NULL,
  `project_id` BIGINT NOT NULL,
  PRIMARY KEY (`binding_id`, `project_id`),
  CONSTRAINT `fk_feishu_binding_projects_binding_id` FOREIGN KEY (`binding_id`) REFERENCES `feishu_bindings` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_feishu_binding_projects_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `feishu_events` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `notification_id` BIGINT,
  `dedup_key` VARCHAR(382) NOT NULL,
  `type` LONGTEXT NOT NULL,
  `title` LONGTEXT NOT NULL,
  `content` LONGTEXT NOT NULL DEFAULT (''),
  `defect_id` BIGINT,
  `case_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_feishu_events_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `feishu_outbox` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `event_id` BIGINT NOT NULL,
  `project_id` BIGINT NOT NULL,
  `chat_id` VARCHAR(512) NOT NULL,
  `status` VARCHAR(381) NOT NULL DEFAULT 'pending',
  `attempts` BIGINT NOT NULL DEFAULT 0,
  `next_retry_at` VARCHAR(381),
  `last_error` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `sent_at` LONGTEXT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_feishu_outbox_1` (`event_id`, `chat_id`),
  CONSTRAINT `fk_feishu_outbox_event_id` FOREIGN KEY (`event_id`) REFERENCES `feishu_events` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `wecom_robots` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` LONGTEXT NOT NULL DEFAULT (''),
  `webhook_url` VARCHAR(512) NOT NULL,
  `scope` LONGTEXT NOT NULL DEFAULT ('project'),
  `project_id` BIGINT,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `from_event_id` BIGINT NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_wecom_robots_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `wecom_events` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `notification_id` BIGINT,
  `dedup_key` VARCHAR(382) NOT NULL,
  `type` LONGTEXT NOT NULL,
  `title` LONGTEXT NOT NULL,
  `content` LONGTEXT NOT NULL DEFAULT (''),
  `defect_id` BIGINT,
  `case_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_wecom_events_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `wecom_outbox` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `event_id` BIGINT NOT NULL,
  `project_id` BIGINT NOT NULL,
  `robot_id` BIGINT NOT NULL,
  `status` VARCHAR(381) NOT NULL DEFAULT 'pending',
  `attempts` BIGINT NOT NULL DEFAULT 0,
  `next_retry_at` VARCHAR(381),
  `last_error` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `sent_at` LONGTEXT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_wecom_outbox_1` (`event_id`, `robot_id`),
  CONSTRAINT `fk_wecom_outbox_event_id` FOREIGN KEY (`event_id`) REFERENCES `wecom_events` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `wecom_robot_projects` (
  `robot_id` BIGINT NOT NULL,
  `project_id` BIGINT NOT NULL,
  PRIMARY KEY (`robot_id`, `project_id`),
  CONSTRAINT `fk_wecom_robot_projects_robot_id` FOREIGN KEY (`robot_id`) REFERENCES `wecom_robots` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_wecom_robot_projects_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_doc_summaries` (
  `requirement_id` BIGINT,
  `content_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `schema_version` BIGINT NOT NULL DEFAULT 1,
  `source_hash` LONGTEXT NOT NULL DEFAULT (''),
  `status` LONGTEXT NOT NULL DEFAULT ('stale'),
  `model` LONGTEXT NOT NULL DEFAULT (''),
  `tokens` BIGINT NOT NULL DEFAULT 0,
  `last_error` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`requirement_id`),
  CONSTRAINT `fk_requirement_doc_summaries_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_doc_summaries_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `decision_runs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `scenario` VARCHAR(382) NOT NULL,
  `scenario_version` LONGTEXT NOT NULL,
  `project_id` BIGINT NOT NULL,
  `entity_type` VARCHAR(512) NOT NULL,
  `entity_id` BIGINT NOT NULL,
  `state_snapshot` LONGTEXT NOT NULL,
  `source_hash` LONGTEXT NOT NULL DEFAULT (''),
  `output_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `model` LONGTEXT NOT NULL DEFAULT (''),
  `status` LONGTEXT NOT NULL DEFAULT ('succeeded'),
  `error_message` LONGTEXT,
  `latency_ms` BIGINT NOT NULL DEFAULT 0,
  `input_tokens` BIGINT NOT NULL DEFAULT 0,
  `output_tokens` BIGINT NOT NULL DEFAULT 0,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_decision_runs_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_decision_runs_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_ai_suggestions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `case_id` BIGINT NOT NULL,
  `project_id` BIGINT NOT NULL,
  `decision_run_id` BIGINT,
  `input_snapshot` LONGTEXT NOT NULL,
  `output_json` LONGTEXT NOT NULL,
  `model` LONGTEXT,
  `status` LONGTEXT NOT NULL DEFAULT ('draft'),
  `applied_by_user_id` BIGINT,
  `applied_at` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `source` VARCHAR(512) NOT NULL DEFAULT 'executability_check',
  `evidence_json` LONGTEXT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_case_ai_suggestions_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_ai_suggestions_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_ai_suggestions_decision_run_id` FOREIGN KEY (`decision_run_id`) REFERENCES `decision_runs` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_case_ai_suggestions_applied_by_user_id` FOREIGN KEY (`applied_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_case_ai_suggestions_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `prototypes` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `source_type` LONGTEXT NOT NULL DEFAULT ('xdpacks') CHECK (source_type IN ('xdpacks','images','link','source')),
  `link_url` LONGTEXT NOT NULL DEFAULT (''),
  `storage_path` LONGTEXT NOT NULL DEFAULT (''),
  `version_label` LONGTEXT NOT NULL DEFAULT (''),
  `note` LONGTEXT NOT NULL DEFAULT (''),
  `uploaded_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `sync_source_path` LONGTEXT NOT NULL DEFAULT (''),
  `sync_status` LONGTEXT NOT NULL DEFAULT (''),
  `synced_at` LONGTEXT NOT NULL DEFAULT (''),
  `sync_error` LONGTEXT NOT NULL DEFAULT (''),
  `sync_parent_path` LONGTEXT NOT NULL DEFAULT (''),
  `sync_keyword` LONGTEXT NOT NULL DEFAULT (''),
  `figma_file_key` LONGTEXT NOT NULL DEFAULT (''),
  `figma_node_id` LONGTEXT NOT NULL DEFAULT (''),
  `sync_fingerprint` LONGTEXT NOT NULL DEFAULT (''),
  `endpoint_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_prototypes_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_prototypes_uploaded_by_user_id` FOREIGN KEY (`uploaded_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `prototype_boards` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `prototype_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `external_guid` LONGTEXT NOT NULL DEFAULT (''),
  `width` BIGINT NOT NULL DEFAULT 0,
  `height` BIGINT NOT NULL DEFAULT 0,
  `image_path` LONGTEXT NOT NULL DEFAULT (''),
  `thumb_path` LONGTEXT NOT NULL DEFAULT (''),
  `sort_order` BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_prototype_boards_prototype_id` FOREIGN KEY (`prototype_id`) REFERENCES `prototypes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_board_links` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `requirement_id` BIGINT NOT NULL,
  `prototype_id` BIGINT NOT NULL,
  `board_id` BIGINT,
  `board_name` LONGTEXT NOT NULL DEFAULT (''),
  `section_id` VARCHAR(512) NOT NULL DEFAULT '',
  `section_title` LONGTEXT NOT NULL DEFAULT (''),
  `drifted` BIGINT NOT NULL DEFAULT 0,
  `bound_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_requirement_board_links_1` (`requirement_id`, `board_id`, `section_id`),
  CONSTRAINT `fk_requirement_board_links_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_board_links_prototype_id` FOREIGN KEY (`prototype_id`) REFERENCES `prototypes` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_board_links_board_id` FOREIGN KEY (`board_id`) REFERENCES `prototype_boards` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_requirement_board_links_bound_by_user_id` FOREIGN KEY (`bound_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `proto_consistency_runs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `requirement_id` BIGINT NOT NULL,
  `project_id` BIGINT NOT NULL,
  `source_hash` LONGTEXT NOT NULL DEFAULT (''),
  `diffs_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `warnings_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `failures_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `group_count` BIGINT NOT NULL DEFAULT 0,
  `board_count` BIGINT NOT NULL DEFAULT 0,
  `model` LONGTEXT NOT NULL DEFAULT (''),
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `prototype_id` BIGINT,
  `walk_snapshot` LONGTEXT NOT NULL DEFAULT (''),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_proto_consistency_runs_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_proto_consistency_runs_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_proto_consistency_runs_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_proto_consistency_runs_prototype_id` FOREIGN KEY (`prototype_id`) REFERENCES `prototypes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_scenarios` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `format` VARCHAR(254) NOT NULL CHECK(format IN ('steps','script','api')),
  `status` VARCHAR(254) NOT NULL DEFAULT 'active' CHECK(status IN ('active','retired')),
  `owner_user_id` BIGINT,
  `timeout_ms` BIGINT NOT NULL DEFAULT 60000,
  `legacy_ref` VARCHAR(512),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_automation_scenarios_legacy_ref` (`legacy_ref`),
  CONSTRAINT `fk_automation_scenarios_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_scenarios_owner_user_id` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_scenario_revisions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `scenario_id` BIGINT NOT NULL,
  `version_no` BIGINT NOT NULL,
  `source` LONGTEXT NOT NULL,
  `checksum` LONGTEXT NOT NULL,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_automation_scenario_revisions_1` (`scenario_id`, `version_no`),
  CONSTRAINT `fk_automation_scenario_revisions_scenario_id` FOREIGN KEY (`scenario_id`) REFERENCES `automation_scenarios` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_scenario_revisions_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_case_links` (
  `case_id` BIGINT NOT NULL,
  `scenario_id` BIGINT NOT NULL,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`case_id`, `scenario_id`),
  CONSTRAINT `fk_automation_case_links_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_case_links_scenario_id` FOREIGN KEY (`scenario_id`) REFERENCES `automation_scenarios` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_case_links_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_scenario_runs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `trigger_type` LONGTEXT NOT NULL DEFAULT ('single') CHECK(trigger_type IN ('single','batch')),
  `status` LONGTEXT NOT NULL DEFAULT ('queued') CHECK(status IN ('queued','running','completed','failed','cancelled')),
  `continue_on_failure` BIGINT NOT NULL DEFAULT 1,
  `environment_name` LONGTEXT NOT NULL DEFAULT (''),
  `total_count` BIGINT NOT NULL DEFAULT 0,
  `passed_count` BIGINT NOT NULL DEFAULT 0,
  `failed_count` BIGINT NOT NULL DEFAULT 0,
  `error_count` BIGINT NOT NULL DEFAULT 0,
  `started_at` LONGTEXT,
  `finished_at` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `schedule_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_automation_scenario_runs_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_scenario_runs_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_automation_scenario_runs_schedule_id` FOREIGN KEY (`schedule_id`) REFERENCES `automation_schedules` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_scenario_run_items` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `run_id` BIGINT NOT NULL,
  `scenario_id` BIGINT,
  `revision_id` BIGINT,
  `format` LONGTEXT,
  `source_snapshot` LONGTEXT NOT NULL DEFAULT (''),
  `status` LONGTEXT NOT NULL DEFAULT ('queued'),
  `result` LONGTEXT,
  `duration_ms` BIGINT NOT NULL DEFAULT 0,
  `error_message` LONGTEXT,
  `log_text` LONGTEXT NOT NULL DEFAULT (''),
  `artifacts` LONGTEXT NOT NULL DEFAULT ('[]'),
  `started_at` LONGTEXT,
  `finished_at` LONGTEXT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_automation_scenario_run_items_1` (`run_id`, `scenario_id`),
  CONSTRAINT `fk_automation_scenario_run_items_run_id` FOREIGN KEY (`run_id`) REFERENCES `automation_scenario_runs` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_scenario_run_items_scenario_id` FOREIGN KEY (`scenario_id`) REFERENCES `automation_scenarios` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_automation_scenario_run_items_revision_id` FOREIGN KEY (`revision_id`) REFERENCES `automation_scenario_revisions` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_scenario_attempts` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `run_item_id` BIGINT NOT NULL,
  `attempt_no` BIGINT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('running'),
  `result` LONGTEXT,
  `duration_ms` BIGINT NOT NULL DEFAULT 0,
  `error_message` LONGTEXT,
  `log_text` LONGTEXT NOT NULL DEFAULT (''),
  `started_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `finished_at` LONGTEXT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_automation_scenario_attempts_run_item_id` FOREIGN KEY (`run_item_id`) REFERENCES `automation_scenario_run_items` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_scenario_artifacts` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `attempt_id` BIGINT NOT NULL,
  `kind` LONGTEXT NOT NULL CHECK(kind IN ('screenshot','trace')),
  `stored_name` LONGTEXT NOT NULL,
  `filename` LONGTEXT,
  `mime` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_automation_scenario_artifacts_attempt_id` FOREIGN KEY (`attempt_id`) REFERENCES `automation_scenario_attempts` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `gitlab_connections` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` LONGTEXT NOT NULL,
  `base_url` VARCHAR(512) NOT NULL,
  `token_encrypted` LONGTEXT NOT NULL,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_gitlab_connections_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `gitlab_repositories` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `connection_id` BIGINT NOT NULL,
  `gitlab_project_id` BIGINT NOT NULL,
  `path_with_namespace` LONGTEXT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `default_branch` LONGTEXT,
  `branch_patterns` LONGTEXT NOT NULL DEFAULT ('[]'),
  `sync_enabled` BIGINT NOT NULL DEFAULT 1,
  `last_synced_at` LONGTEXT,
  `last_sync_status` LONGTEXT NOT NULL DEFAULT ('idle'),
  `last_error` LONGTEXT,
  `last_error_at` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_gitlab_repositories_1` (`connection_id`, `gitlab_project_id`),
  CONSTRAINT `fk_gitlab_repositories_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_gitlab_repositories_connection_id` FOREIGN KEY (`connection_id`) REFERENCES `gitlab_connections` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_gitlab_repositories_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `gitlab_pushes` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `repository_id` BIGINT NOT NULL,
  `event_key` VARCHAR(512) NOT NULL,
  `ref` LONGTEXT,
  `before_sha` LONGTEXT,
  `after_sha` VARCHAR(512),
  `action` LONGTEXT,
  `author_name` LONGTEXT,
  `author_email` LONGTEXT,
  `title` LONGTEXT,
  `pushed_at` VARCHAR(512) NOT NULL,
  `commit_count` BIGINT NOT NULL DEFAULT 0,
  `files_complete` BIGINT NOT NULL DEFAULT 1,
  `analysis_status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `analysis_error` LONGTEXT,
  `superseded` BIGINT NOT NULL DEFAULT 0,
  `synced_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `change_intent` LONGTEXT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_gitlab_pushes_1` (`repository_id`, `event_key`),
  CONSTRAINT `fk_gitlab_pushes_repository_id` FOREIGN KEY (`repository_id`) REFERENCES `gitlab_repositories` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `gitlab_commits` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `repository_id` BIGINT NOT NULL,
  `sha` VARCHAR(512) NOT NULL,
  `title` LONGTEXT NOT NULL DEFAULT (''),
  `message` LONGTEXT NOT NULL DEFAULT (''),
  `author_name` LONGTEXT,
  `author_email` LONGTEXT,
  `committed_at` LONGTEXT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_gitlab_commits_1` (`repository_id`, `sha`),
  CONSTRAINT `fk_gitlab_commits_repository_id` FOREIGN KEY (`repository_id`) REFERENCES `gitlab_repositories` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `gitlab_push_commits` (
  `push_id` BIGINT NOT NULL,
  `commit_id` BIGINT NOT NULL,
  PRIMARY KEY (`push_id`, `commit_id`),
  CONSTRAINT `fk_gitlab_push_commits_push_id` FOREIGN KEY (`push_id`) REFERENCES `gitlab_pushes` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_gitlab_push_commits_commit_id` FOREIGN KEY (`commit_id`) REFERENCES `gitlab_commits` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `gitlab_push_files` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `push_id` BIGINT NOT NULL,
  `path` VARCHAR(512) NOT NULL,
  `old_path` LONGTEXT,
  `change_type` LONGTEXT NOT NULL DEFAULT ('modified'),
  `additions` BIGINT NOT NULL DEFAULT 0,
  `deletions` BIGINT NOT NULL DEFAULT 0,
  `diff_excerpt` LONGTEXT,
  `diff_complete` BIGINT NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_gitlab_push_files_1` (`push_id`, `path`),
  CONSTRAINT `fk_gitlab_push_files_push_id` FOREIGN KEY (`push_id`) REFERENCES `gitlab_pushes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `regression_rules` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `repository_id` BIGINT,
  `rule_type` LONGTEXT NOT NULL,
  `pattern` LONGTEXT NOT NULL,
  `module_id` BIGINT,
  `include_subtree` BIGINT NOT NULL DEFAULT 1,
  `priority` BIGINT NOT NULL DEFAULT 100,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `note` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_regression_rules_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_rules_repository_id` FOREIGN KEY (`repository_id`) REFERENCES `gitlab_repositories` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_rules_module_id` FOREIGN KEY (`module_id`) REFERENCES `modules` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_rules_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `regression_candidates` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `repository_id` BIGINT NOT NULL,
  `push_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `reason_type` LONGTEXT NOT NULL DEFAULT ('path_rule'),
  `reasons_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `score` DOUBLE NOT NULL DEFAULT 0,
  `status` VARCHAR(381) NOT NULL DEFAULT 'pending',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `tier` VARCHAR(381) NOT NULL DEFAULT 'optional',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_regression_candidates_1` (`push_id`, `case_id`),
  CONSTRAINT `fk_regression_candidates_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_candidates_repository_id` FOREIGN KEY (`repository_id`) REFERENCES `gitlab_repositories` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_candidates_push_id` FOREIGN KEY (`push_id`) REFERENCES `gitlab_pushes` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_candidates_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `regression_settings` (
  `project_id` BIGINT,
  `core_baseline_enabled` BIGINT NOT NULL DEFAULT 1,
  `core_baseline_max` BIGINT NOT NULL DEFAULT 30,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`project_id`),
  CONSTRAINT `fk_regression_settings_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `regression_batches` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `version_id` BIGINT NOT NULL,
  `round_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `push_count` BIGINT NOT NULL DEFAULT 0,
  `case_count` BIGINT NOT NULL DEFAULT 0,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_regression_batches_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_batches_version_id` FOREIGN KEY (`version_id`) REFERENCES `versions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_batches_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_batches_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `regression_batch_pushes` (
  `batch_id` BIGINT NOT NULL,
  `push_id` BIGINT NOT NULL,
  PRIMARY KEY (`batch_id`, `push_id`),
  CONSTRAINT `fk_regression_batch_pushes_batch_id` FOREIGN KEY (`batch_id`) REFERENCES `regression_batches` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_batch_pushes_push_id` FOREIGN KEY (`push_id`) REFERENCES `gitlab_pushes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `regression_batch_cases` (
  `batch_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `reason_type` LONGTEXT NOT NULL DEFAULT ('manual'),
  `reason` LONGTEXT NOT NULL DEFAULT (''),
  PRIMARY KEY (`batch_id`, `case_id`),
  CONSTRAINT `fk_regression_batch_cases_batch_id` FOREIGN KEY (`batch_id`) REFERENCES `regression_batches` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_regression_batch_cases_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `gitlab_sync_runs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `repository_id` BIGINT,
  `trigger` LONGTEXT NOT NULL DEFAULT ('auto'),
  `status` LONGTEXT NOT NULL DEFAULT ('running'),
  `started_at` LONGTEXT NOT NULL,
  `finished_at` LONGTEXT,
  `pushes_found` BIGINT NOT NULL DEFAULT 0,
  `pushes_created` BIGINT NOT NULL DEFAULT 0,
  `commits_found` BIGINT NOT NULL DEFAULT 0,
  `files_found` BIGINT NOT NULL DEFAULT 0,
  `candidates_created` BIGINT NOT NULL DEFAULT 0,
  `error` LONGTEXT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_gitlab_sync_runs_repository_id` FOREIGN KEY (`repository_id`) REFERENCES `gitlab_repositories` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_point_paths` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `requirement_point_id` BIGINT NOT NULL,
  `repository_id` BIGINT,
  `path_glob` LONGTEXT NOT NULL DEFAULT (''),
  `keyword` LONGTEXT NOT NULL DEFAULT (''),
  `note` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_requirement_point_paths_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_point_paths_requirement_point_id` FOREIGN KEY (`requirement_point_id`) REFERENCES `requirement_points` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_point_paths_repository_id` FOREIGN KEY (`repository_id`) REFERENCES `gitlab_repositories` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_point_paths_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CHECK (length(trim(path_glob)) > 0 OR length(trim(keyword)) > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_run_items` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `run_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `asset_id` BIGINT,
  `revision_id` BIGINT,
  `asset_type` LONGTEXT,
  `source_snapshot` LONGTEXT NOT NULL DEFAULT (''),
  `status` LONGTEXT NOT NULL DEFAULT ('queued'),
  `result` LONGTEXT,
  `duration_ms` BIGINT NOT NULL DEFAULT 0,
  `error_message` LONGTEXT,
  `response_data` LONGTEXT NOT NULL DEFAULT ('{}'),
  `log_text` LONGTEXT NOT NULL DEFAULT (''),
  `artifacts` LONGTEXT NOT NULL DEFAULT ('[]'),
  `started_at` LONGTEXT,
  `finished_at` LONGTEXT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_automation_run_items_1` (`run_id`, `case_id`),
  CONSTRAINT `fk_automation_run_items_run_id` FOREIGN KEY (`run_id`) REFERENCES `automation_runs` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_run_items_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `execution_case_maintenance_logs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `round_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `user_id` BIGINT,
  `user_name` LONGTEXT NOT NULL DEFAULT (''),
  `before_json` LONGTEXT NOT NULL,
  `after_json` LONGTEXT NOT NULL,
  `snapshot_synced` BIGINT NOT NULL DEFAULT 0,
  `snapshot_written` BIGINT NOT NULL DEFAULT 0,
  `suggestion_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `undone_at` LONGTEXT,
  `undone_by_user_id` BIGINT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_execution_case_maintenance_logs_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_case_maintenance_logs_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_case_maintenance_logs_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_execution_case_maintenance_logs_suggestion_id` FOREIGN KEY (`suggestion_id`) REFERENCES `case_ai_suggestions` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_execution_case_maintenance_logs_undone_by_user_id` FOREIGN KEY (`undone_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_test_points` (
  `case_id` BIGINT NOT NULL,
  `test_point_id` BIGINT NOT NULL,
  `project_id` BIGINT NOT NULL,
  `source` LONGTEXT NOT NULL DEFAULT ('ai'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`case_id`, `test_point_id`),
  CONSTRAINT `fk_case_test_points_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_test_points_test_point_id` FOREIGN KEY (`test_point_id`) REFERENCES `test_points` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_test_points_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_tool_approvals` (
  `id` VARCHAR(381),
  `project_id` BIGINT,
  `task_id` BIGINT,
  `owner_user_id` BIGINT,
  `owner_name` LONGTEXT NOT NULL DEFAULT (''),
  `tool_name` LONGTEXT NOT NULL,
  `tool_input` LONGTEXT NOT NULL DEFAULT ('{}'),
  `risk` LONGTEXT NOT NULL DEFAULT ('write'),
  `status` VARCHAR(381) NOT NULL DEFAULT 'pending',
  `reason` LONGTEXT NOT NULL DEFAULT (''),
  `decided_by_user_id` BIGINT,
  `decided_by_name` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `decided_at` LONGTEXT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_ai_tool_approvals_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ai_tool_approvals_task_id` FOREIGN KEY (`task_id`) REFERENCES `ai_work_tasks` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ai_tool_approvals_owner_user_id` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ai_tool_approvals_decided_by_user_id` FOREIGN KEY (`decided_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_coverage_audits` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `requirement_id` BIGINT NOT NULL,
  `project_id` BIGINT NOT NULL,
  `source_hash` LONGTEXT NOT NULL DEFAULT (''),
  `summary_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `segments_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `point_gaps_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `case_gaps_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_requirement_coverage_audits_1` (`requirement_id`),
  CONSTRAINT `fk_requirement_coverage_audits_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_coverage_audits_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_coverage_dispositions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `requirement_id` BIGINT NOT NULL,
  `segment_hash` VARCHAR(512) NOT NULL,
  `segment_no` BIGINT NOT NULL DEFAULT 0,
  `segment_text` LONGTEXT NOT NULL DEFAULT (''),
  `status` LONGTEXT NOT NULL,
  `test_point_id` BIGINT,
  `note` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_requirement_coverage_dispositions_1` (`requirement_id`, `segment_hash`),
  CONSTRAINT `fk_requirement_coverage_dispositions_requirement_id` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_requirement_coverage_dispositions_test_point_id` FOREIGN KEY (`test_point_id`) REFERENCES `test_points` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_requirement_coverage_dispositions_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `requirement_extraction_task_batches` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `task_id` BIGINT NOT NULL,
  `batch_key` VARCHAR(512) NOT NULL,
  `mode` LONGTEXT NOT NULL,
  `doc_key` BIGINT,
  `point_indexes` LONGTEXT NOT NULL,
  `target` BIGINT NOT NULL,
  `status` VARCHAR(512) NOT NULL,
  `cases_json` LONGTEXT,
  `error` LONGTEXT,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `mcp_oauth_clients` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `client_id` VARCHAR(512) NOT NULL,
  `client_name` LONGTEXT NOT NULL DEFAULT (''),
  `redirect_uris` LONGTEXT NOT NULL DEFAULT ('[]'),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_mcp_oauth_clients_client_id` (`client_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `mcp_oauth_codes` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(512) NOT NULL,
  `client_id` LONGTEXT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `redirect_uri` LONGTEXT NOT NULL,
  `code_challenge` LONGTEXT NOT NULL DEFAULT (''),
  `code_challenge_method` LONGTEXT NOT NULL DEFAULT ('S256'),
  `scope` LONGTEXT NOT NULL DEFAULT (''),
  `expires_at` LONGTEXT NOT NULL,
  `consumed_at` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_mcp_oauth_codes_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `mcp_oauth_tokens` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `token_id` VARCHAR(512) NOT NULL,
  `client_id` VARCHAR(512) NOT NULL,
  `user_id` BIGINT NOT NULL,
  `expires_at` LONGTEXT NOT NULL,
  `revoked_at` LONGTEXT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_used_at` LONGTEXT,
  `call_count` BIGINT NOT NULL DEFAULT 0,
  `scope` LONGTEXT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_mcp_oauth_tokens_token_id` (`token_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `execution_backfill_drafts` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `round_id` BIGINT NOT NULL,
  `case_id` BIGINT NOT NULL,
  `endpoint_id` BIGINT NOT NULL DEFAULT 0,
  `proposed_result` LONGTEXT NOT NULL,
  `reason` LONGTEXT NOT NULL,
  `evidence` LONGTEXT NOT NULL DEFAULT ('[]'),
  `status` VARCHAR(512) NOT NULL DEFAULT 'pending',
  `mcp_client` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `decided_by_user_id` BIGINT,
  `decided_at` LONGTEXT,
  `applied_record_id` BIGINT,
  `reject_reason` LONGTEXT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_execution_backfill_drafts_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_backfill_drafts_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_backfill_drafts_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_execution_backfill_drafts_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_execution_backfill_drafts_decided_by_user_id` FOREIGN KEY (`decided_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `ai_usage_log` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `source` LONGTEXT NOT NULL DEFAULT (''),
  `model` VARCHAR(382) NOT NULL DEFAULT '',
  `kind` LONGTEXT NOT NULL DEFAULT ('nonstream'),
  `prompt_tokens` BIGINT NOT NULL DEFAULT 0,
  `completion_tokens` BIGINT NOT NULL DEFAULT 0,
  `total_tokens` BIGINT NOT NULL DEFAULT 0,
  `estimated` BIGINT NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `notification_reminder_dismissals` (
  `user_id` BIGINT NOT NULL,
  `defect_id` BIGINT NOT NULL,
  `type` VARCHAR(380) NOT NULL,
  `dismissed_on` VARCHAR(380) NOT NULL,
  PRIMARY KEY (`user_id`, `defect_id`, `type`, `dismissed_on`),
  CONSTRAINT `fk_notification_reminder_dismissals_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_notification_reminder_dismissals_defect_id` FOREIGN KEY (`defect_id`) REFERENCES `defects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `notification_round_dismissals` (
  `user_id` BIGINT NOT NULL,
  `round_id` BIGINT NOT NULL,
  `type` VARCHAR(380) NOT NULL,
  `dismissed_on` VARCHAR(380) NOT NULL,
  PRIMARY KEY (`user_id`, `round_id`, `type`, `dismissed_on`),
  CONSTRAINT `fk_notification_round_dismissals_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_notification_round_dismissals_round_id` FOREIGN KEY (`round_id`) REFERENCES `rounds` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `notification_preferences` (
  `user_id` BIGINT,
  `toast_enabled` BIGINT NOT NULL DEFAULT 1,
  `muted_types` LONGTEXT NOT NULL DEFAULT ('[]'),
  `muted_project_ids` LONGTEXT NOT NULL DEFAULT ('[]'),
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_notification_preferences_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `performance_scenarios` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` VARCHAR(512) NOT NULL,
  `script` LONGTEXT NOT NULL DEFAULT (''),
  `options_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `status` LONGTEXT NOT NULL DEFAULT ('active') CHECK (status IN ('active', 'retired')),
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_performance_scenarios_1` (`project_id`, `name`),
  CONSTRAINT `fk_performance_scenarios_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_performance_scenarios_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `performance_runs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `scenario_id` BIGINT,
  `project_id` BIGINT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('running') CHECK (status IN ('running', 'passed', 'failed', 'canceled', 'error')),
  `exit_code` BIGINT,
  `duration_ms` BIGINT,
  `summary_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `series_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `thresholds_ok` BIGINT,
  `error` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_performance_runs_scenario_id` FOREIGN KEY (`scenario_id`) REFERENCES `performance_scenarios` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_performance_runs_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_performance_runs_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `api_definitions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `method` VARCHAR(381) NOT NULL DEFAULT 'GET',
  `path` VARCHAR(381) NOT NULL DEFAULT '/',
  `folder` VARCHAR(512) NOT NULL DEFAULT '',
  `headers` LONGTEXT NOT NULL DEFAULT ('[]'),
  `body` LONGTEXT NOT NULL DEFAULT (''),
  `body_type` LONGTEXT NOT NULL DEFAULT ('none'),
  `response_definition` LONGTEXT NOT NULL DEFAULT (''),
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `status` LONGTEXT NOT NULL DEFAULT ('active') CHECK (status IN ('active', 'retired')),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `content_hash` LONGTEXT NOT NULL DEFAULT (''),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_api_definitions_1` (`project_id`, `method`, `path`),
  CONSTRAINT `fk_api_definitions_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `organizations` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` LONGTEXT NOT NULL,
  `code` VARCHAR(512),
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_organizations_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `org_members` (
  `org_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `role_id` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`org_id`, `user_id`, `role_id`),
  CONSTRAINT `fk_org_members_org_id` FOREIGN KEY (`org_id`) REFERENCES `organizations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_members_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_members_role_id` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `mock_scenarios` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `token` VARCHAR(512) NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_mock_scenarios_token` (`token`),
  CONSTRAINT `fk_mock_scenarios_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_mock_scenarios_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `mock_rules` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `scenario_id` BIGINT NOT NULL,
  `priority` BIGINT NOT NULL DEFAULT 100,
  `name` LONGTEXT NOT NULL DEFAULT (''),
  `conditions` LONGTEXT NOT NULL DEFAULT ('[]'),
  `response_status` BIGINT NOT NULL DEFAULT 200,
  `response_headers` LONGTEXT NOT NULL DEFAULT ('{}'),
  `response_body` LONGTEXT NOT NULL DEFAULT (''),
  `response_body_type` LONGTEXT NOT NULL DEFAULT ('json') CHECK (response_body_type IN ('json', 'text', 'xml', 'html')),
  `delay_ms` BIGINT NOT NULL DEFAULT 0,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `hit_count` BIGINT NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `definition_id` BIGINT,
  `delay_mode` LONGTEXT NOT NULL DEFAULT ('fixed') CHECK (delay_mode IN ('fixed', 'random')),
  `delay_min_ms` BIGINT NOT NULL DEFAULT 0,
  `delay_max_ms` BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_mock_rules_scenario_id` FOREIGN KEY (`scenario_id`) REFERENCES `mock_scenarios` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_mock_rules_definition_id` FOREIGN KEY (`definition_id`) REFERENCES `api_definitions` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_reviews` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `status` VARCHAR(512) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'finished', 'cancelled')),
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `finished_at` LONGTEXT,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_case_reviews_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_reviews_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_reviewers` (
  `review_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`review_id`, `user_id`),
  CONSTRAINT `fk_case_reviewers_review_id` FOREIGN KEY (`review_id`) REFERENCES `case_reviews` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_reviewers_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `case_review_items` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `review_id` BIGINT NOT NULL,
  `case_id` BIGINT,
  `conclusion` LONGTEXT NOT NULL DEFAULT ('待评审') CHECK (conclusion IN ('待评审', '通过', '不通过')),
  `reviewer_user_id` BIGINT,
  `comment` LONGTEXT NOT NULL DEFAULT (''),
  `reviewed_at` LONGTEXT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_case_review_items_1` (`review_id`, `case_id`),
  CONSTRAINT `fk_case_review_items_review_id` FOREIGN KEY (`review_id`) REFERENCES `case_reviews` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_case_review_items_case_id` FOREIGN KEY (`case_id`) REFERENCES `cases` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_case_review_items_reviewer_user_id` FOREIGN KEY (`reviewer_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `zentao_connections` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `base_url` LONGTEXT NOT NULL,
  `api_code` LONGTEXT NOT NULL,
  `api_key_encrypted` LONGTEXT NOT NULL,
  `product_id` BIGINT NOT NULL,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `last_synced_at` LONGTEXT,
  `last_sync_status` LONGTEXT NOT NULL DEFAULT ('idle'),
  `last_error` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_zentao_connections_1` (`project_id`),
  CONSTRAINT `fk_zentao_connections_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_zentao_connections_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `api_keys` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `key_hash` VARCHAR(512) NOT NULL,
  `key_prefix` LONGTEXT NOT NULL DEFAULT (''),
  `scopes` LONGTEXT NOT NULL DEFAULT ('["full"]'),
  `last_used_at` LONGTEXT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `revoked_at` VARCHAR(512),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_api_keys_key_hash` (`key_hash`),
  CONSTRAINT `fk_api_keys_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_api_keys_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `automation_schedules` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `name` VARCHAR(512) NOT NULL,
  `scenario_ids` LONGTEXT NOT NULL DEFAULT ('[]'),
  `environment_name` LONGTEXT NOT NULL DEFAULT (''),
  `continue_on_failure` BIGINT NOT NULL DEFAULT 1,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `schedule_kind` LONGTEXT NOT NULL CHECK(schedule_kind IN ('daily','weekly','monthly','cron')),
  `schedule_config` LONGTEXT NOT NULL DEFAULT ('{}'),
  `next_run_at` BIGINT,
  `last_run_at` LONGTEXT,
  `last_run_id` BIGINT,
  `created_by_user_id` BIGINT,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_automation_schedules_1` (`project_id`, `name`),
  CONSTRAINT `fk_automation_schedules_project_id` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_automation_schedules_created_by_user_id` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE INDEX `idx_cases_project` ON `cases` (`project_id`);
CREATE INDEX `idx_cases_module` ON `cases` (`module_id`);
CREATE INDEX `idx_cases_title` ON `cases` (`title`);
CREATE INDEX `idx_versions_project` ON `versions` (`project_id`);
CREATE INDEX `idx_vc_version` ON `version_cases` (`version_id`);
CREATE INDEX `idx_rounds_version` ON `rounds` (`version_id`);
CREATE INDEX `idx_records_case` ON `exec_records` (`case_id`);
CREATE INDEX `idx_records_round` ON `exec_records` (`round_id`);
CREATE INDEX `idx_records_version` ON `exec_records` (`version_id`);
CREATE INDEX `idx_ai_memory_project` ON `ai_memory` (`project_id`, `id`);
CREATE INDEX `idx_api_cases_project` ON `api_cases` (`project_id`);
CREATE INDEX `idx_req_project` ON `requirements` (`project_id`);
CREATE INDEX `idx_req_points` ON `requirement_points` (`requirement_id`);
CREATE INDEX `idx_req_comments` ON `req_comments` (`point_id`);
CREATE INDEX `idx_test_points` ON `test_points` (`project_id`, `requirement_id`);
CREATE INDEX `idx_ai_tasks_project` ON `ai_tasks` (`project_id`, `id`);
CREATE INDEX `idx_ai_chunks_project` ON `ai_chunks` (`project_id`, `source_type`, `source_id`);
CREATE INDEX `idx_ai_chunks_status` ON `ai_chunks` (`embedding_status`, `id`);
CREATE INDEX `idx_ai_vector_jobs_project` ON `ai_vector_jobs` (`project_id`, `id`);
CREATE INDEX `idx_skill_files_skill` ON `skill_files` (`skill_id`, `path`);
CREATE INDEX `idx_reports_project` ON `reports` (`project_id`, `updated_at`);
CREATE INDEX `idx_round_cases_round` ON `round_cases` (`round_id`, `sort`, `id`);
CREATE INDEX `idx_ai_work_tasks_project` ON `ai_work_tasks` (`project_id`, `id` DESC);
CREATE INDEX `idx_ai_work_messages_task` ON `ai_work_messages` (`task_id`, `id`);
CREATE INDEX `idx_version_members_user` ON `version_members` (`user_id`, `version_id`);
CREATE INDEX `idx_version_case_assignments_assignee` ON `version_case_assignments` (`version_id`, `assignee_user_id`);
CREATE INDEX `idx_ai_memory_owner` ON `ai_memory` (`project_id`, `owner_user_id`, `id`);
CREATE INDEX `idx_ai_work_tasks_owner` ON `ai_work_tasks` (`project_id`, `owner_user_id`, `id` DESC);
CREATE INDEX `idx_case_insights_case` ON `case_insights` (`case_id`, `updated_at` DESC);
CREATE INDEX `idx_case_insights_project` ON `case_insights` (`project_id`, `updated_at` DESC);
CREATE INDEX `idx_case_insight_users_user` ON `case_insight_users` (`user_id`, `last_seen_at` DESC);
CREATE INDEX `idx_records_round_case_latest` ON `exec_records` (`round_id`, `case_id`, `id` DESC);
CREATE INDEX `idx_cases_requirement_point` ON `cases` (`requirement_point_id`);
CREATE INDEX `idx_req_point_ai_project` ON `requirement_point_ai_analysis` (`project_id`, `requirement_id`, `requirement_point_id`);
CREATE INDEX `idx_req_point_ai_hash` ON `requirement_point_ai_analysis` (`requirement_point_id`, `source_hash`);
CREATE INDEX `idx_ai_chunks_lookup` ON `ai_chunks` (`project_id`, `source_type`, `source_id`, `chunk_index`);
CREATE INDEX `idx_req_point_ai_status` ON `requirement_point_ai_analysis` (`project_id`, `status`, `updated_at` DESC);
CREATE INDEX `idx_case_ai_optimizations_lookup` ON `case_ai_optimizations` (`project_id`, `case_id`, `input_hash`, `source_hash`);
CREATE INDEX `idx_defects_project` ON `defects` (`project_id`, `id` DESC);
CREATE INDEX `idx_defects_status` ON `defects` (`project_id`, `status`, `id` DESC);
CREATE INDEX `idx_defects_assignee` ON `defects` (`assignee_user_id`, `status`);
CREATE INDEX `idx_defect_cases_case` ON `defect_cases` (`case_id`, `defect_id`);
CREATE INDEX `idx_defect_exec_records_record` ON `defect_exec_records` (`exec_record_id`, `defect_id`);
CREATE INDEX `idx_defect_requirements_req` ON `defect_requirements` (`requirement_id`, `requirement_point_id`);
CREATE INDEX `idx_defect_versions_version` ON `defect_versions` (`version_id`, `defect_id`);
CREATE INDEX `idx_defect_comments` ON `defect_comments` (`defect_id`, `id`);
CREATE INDEX `idx_defect_events` ON `defect_events` (`defect_id`, `id` DESC);
CREATE INDEX `idx_defect_ai_suggestions` ON `defect_ai_suggestions` (`defect_id`, `id` DESC);
CREATE INDEX `idx_defect_shares_defect` ON `defect_shares` (`defect_id`, `id` DESC);
CREATE INDEX `idx_defects_target_date` ON `defects` (`project_id`, `target_fix_date`, `status`);
CREATE INDEX `idx_defects_verifier` ON `defects` (`verifier_user_id`, `status`);
CREATE INDEX `idx_defects_duplicate` ON `defects` (`duplicate_of_defect_id`);
CREATE INDEX `idx_defect_watchers_user` ON `defect_watchers` (`user_id`, `defect_id`);
CREATE INDEX `idx_notifications_user` ON `notifications` (`user_id`, `read_at`, `id` DESC);
CREATE INDEX `idx_notifications_defect` ON `notifications` (`defect_id`, `id` DESC);
CREATE INDEX `idx_defect_templates_project` ON `defect_templates` (`project_id`, `id` DESC);
CREATE INDEX `idx_defects_cycle` ON `defects` (`project_id`, `verification_cycle`, `status`);
CREATE INDEX `idx_exec_records_defect` ON `exec_records` (`defect_id`, `executed_at` DESC);
CREATE INDEX `idx_project_endpoints_project` ON `project_endpoints` (`project_id`, `sort`, `id`);
CREATE INDEX `idx_business_domains_project` ON `business_domains` (`project_id`, `sort`, `id`);
CREATE INDEX `idx_cases_endpoint` ON `cases` (`project_id`, `endpoint_id`);
CREATE INDEX `idx_cases_business_domain` ON `cases` (`project_id`, `business_domain_id`);
CREATE INDEX `idx_requirement_points_endpoint` ON `requirement_points` (`endpoint_id`);
CREATE INDEX `idx_requirement_points_domain` ON `requirement_points` (`business_domain_id`);
CREATE INDEX `idx_automation_runs_project` ON `automation_runs` (`project_id`, `id` DESC);
CREATE INDEX `idx_exec_records_automation` ON `exec_records` (`automation_run_id`, `executed_at` DESC);
CREATE INDEX `idx_automation_env_project` ON `automation_environments` (`project_id`, `name`);
CREATE UNIQUE INDEX `idx_defect_requirements_unique_link` ON `defect_requirements` (`defect_id`, (COALESCE(requirement_id, 0)), (COALESCE(requirement_point_id, 0)));
CREATE INDEX `idx_api_history_project` ON `api_history` (`project_id`, `id`);
CREATE INDEX `idx_execution_drafts_user` ON `execution_drafts` (`user_id`, `updated_at` DESC);
CREATE INDEX `idx_execution_events_case` ON `execution_events` (`round_id`, `case_id`, `id` DESC);
CREATE INDEX `idx_execution_attachments_record` ON `execution_attachments` (`record_id`, `deleted_at`);
CREATE INDEX `idx_execution_attachments_temp` ON `execution_attachments` (`created_at`, `bound_at`, `deleted_at`);
CREATE INDEX `idx_user_roles_scope` ON `user_role_assignments` (`user_id`, `scope_type`, `scope_id`);
CREATE INDEX `idx_project_members_user` ON `project_members` (`user_id`, `project_id`);
CREATE INDEX `idx_iterations_project` ON `iterations` (`project_id`, `id` DESC);
CREATE INDEX `idx_dev_tasks_project` ON `dev_tasks` (`project_id`, `status`, `id` DESC);
CREATE INDEX `idx_releases_project` ON `releases` (`project_id`, `id` DESC);
CREATE INDEX `idx_defect_node_assignments_defect` ON `defect_node_assignments` (`defect_id`, `id` DESC);
CREATE INDEX `idx_defect_node_assignments_assignee` ON `defect_node_assignments` (`assigned_to_user_id`, `to_status`, `completed_at`);
CREATE INDEX `idx_case_comments_case` ON `case_comments` (`case_id`, `id` DESC);
CREATE INDEX `idx_case_action_logs_case` ON `case_action_logs` (`case_id`, `id` DESC);
CREATE INDEX `idx_notifications_case` ON `notifications` (`case_id`, `id` DESC);
CREATE INDEX `idx_case_endpoints_endpoint` ON `case_endpoints` (`endpoint_id`);
CREATE INDEX `idx_records_endpoint` ON `exec_records` (`endpoint_id`);
CREATE UNIQUE INDEX `idx_round_case_execution_instance` ON `round_case_execution` (`round_id`, `case_id`, (COALESCE(endpoint_id, 0)));
CREATE INDEX `idx_round_case_execution_round` ON `round_case_execution` (`round_id`);
CREATE INDEX `idx_api_cases_folder` ON `api_cases` (`project_id`, `folder`);
CREATE INDEX `idx_defect_attachments_defect` ON `defect_attachments` (`defect_id`, `id`);
CREATE INDEX `idx_defect_attachments_storage` ON `defect_attachments` (`storage_key`);
CREATE INDEX `idx_test_points_requirement_point` ON `test_points` (`requirement_point_id`);
CREATE INDEX `idx_requirement_scenarios_doc` ON `requirement_scenarios` (`requirement_id`);
CREATE INDEX `idx_req_scenario_items_scenario` ON `requirement_scenario_items` (`scenario_id`);
CREATE INDEX `idx_req_scenario_items_point` ON `requirement_scenario_items` (`requirement_point_id`);
CREATE INDEX `idx_ai_attachments_task` ON `ai_attachments` (`task_id`);
CREATE INDEX `idx_ai_attachments_owner` ON `ai_attachments` (`owner_user_id`, `id` DESC);
CREATE INDEX `idx_dev_tasks_requirement_point` ON `dev_tasks` (`requirement_point_id`);
CREATE INDEX `idx_dev_tasks_endpoint` ON `dev_tasks` (`endpoint_id`);
CREATE INDEX `idx_req_annotations_doc` ON `requirement_annotations` (`requirement_id`, `section_id`, `start_offset`);
CREATE INDEX `idx_req_annotation_comments` ON `requirement_annotation_comments` (`annotation_id`, `id`);
CREATE INDEX `idx_requirements_endpoint` ON `requirements` (`endpoint_id`);
CREATE INDEX `idx_ai_chunks_vec_backfill` ON `ai_chunks` (`id`);
CREATE INDEX `idx_ai_chunks_meta` ON `ai_chunks` (`project_id`, `title`, `content_hash`, `embedding_model`, `embedding_status`);
CREATE INDEX `idx_req_annotation_att_annotation` ON `requirement_annotation_attachments` (`annotation_id`);
CREATE INDEX `idx_req_annotation_att_comment` ON `requirement_annotation_attachments` (`comment_id`);
CREATE INDEX `idx_req_annotation_att_orphan` ON `requirement_annotation_attachments` (`created_at`);
CREATE INDEX `idx_import_sessions_expiry` ON `import_sessions` (`expires_at`);
CREATE INDEX `idx_import_batches_project` ON `import_batches` (`project_id`, `created_at` DESC);
CREATE INDEX `idx_cases_import_batch` ON `cases` (`import_batch_id`);
CREATE INDEX `idx_req_annotation_comments_reply` ON `requirement_annotation_comments` (`reply_to_id`);
CREATE UNIQUE INDEX `idx_requirements_code` ON `requirements` (`project_id`, `code`);
CREATE UNIQUE INDEX `idx_req_points_code` ON `requirement_points` (`requirement_id`, `code`);
CREATE INDEX `idx_version_risks_version` ON `version_risks` (`version_id`, `status`);
CREATE INDEX `idx_req_extract_tasks_req` ON `requirement_extraction_tasks` (`requirement_id`, `id` DESC);
CREATE INDEX `idx_req_extract_tasks_user_kind` ON `requirement_extraction_tasks` (`created_by_user_id`, `kind`, `id` DESC);
CREATE INDEX `idx_req_point_polish_point` ON `requirement_point_polish` (`requirement_point_id`, `source_hash`);
CREATE INDEX `idx_wechat_bot_messages_chat` ON `bot_messages` (`chat_id`, `id` DESC);
CREATE INDEX `idx_wechat_bot_messages_recent` ON `bot_messages` (`id` DESC);
CREATE INDEX `idx_wechat_bot_messages_channel` ON `bot_messages` (`channel`, `id` DESC);
CREATE INDEX `idx_feishu_bindings_project` ON `feishu_bindings` (`project_id`, `enabled`);
CREATE INDEX `idx_feishu_binding_projects_project` ON `feishu_binding_projects` (`project_id`);
CREATE INDEX `idx_feishu_events_dedup` ON `feishu_events` (`dedup_key`, `created_at`);
CREATE INDEX `idx_feishu_events_project` ON `feishu_events` (`project_id`, `id`);
CREATE INDEX `idx_feishu_outbox_pending` ON `feishu_outbox` (`status`, `next_retry_at`, `id`);
CREATE INDEX `idx_feishu_outbox_recent` ON `feishu_outbox` (`id` DESC);
CREATE INDEX `idx_wecom_robots_project` ON `wecom_robots` (`project_id`, `enabled`);
CREATE INDEX `idx_wecom_events_dedup` ON `wecom_events` (`dedup_key`, `created_at`);
CREATE INDEX `idx_wecom_events_project` ON `wecom_events` (`project_id`, `id`);
CREATE INDEX `idx_wecom_outbox_pending` ON `wecom_outbox` (`status`, `next_retry_at`, `id`);
CREATE INDEX `idx_wecom_outbox_recent` ON `wecom_outbox` (`id` DESC);
CREATE INDEX `idx_wecom_robot_projects_project` ON `wecom_robot_projects` (`project_id`);
CREATE UNIQUE INDEX `idx_wecom_robots_webhook` ON `wecom_robots` (`webhook_url`);
CREATE INDEX `idx_decision_runs_entity` ON `decision_runs` (`entity_type`, `entity_id`, `id` DESC);
CREATE INDEX `idx_decision_runs_scenario` ON `decision_runs` (`scenario`, `created_at` DESC);
CREATE INDEX `idx_case_ai_suggestions_case` ON `case_ai_suggestions` (`case_id`, `id` DESC);
CREATE INDEX `idx_cases_author_user` ON `cases` (`author_user_id`);
CREATE INDEX `idx_prototypes_project` ON `prototypes` (`project_id`);
CREATE INDEX `idx_prototype_boards_prototype` ON `prototype_boards` (`prototype_id`);
CREATE INDEX `idx_requirement_board_links_requirement` ON `requirement_board_links` (`requirement_id`);
CREATE INDEX `idx_requirement_board_links_board` ON `requirement_board_links` (`board_id`);
CREATE INDEX `idx_proto_consistency_req` ON `proto_consistency_runs` (`requirement_id`, `id` DESC);
CREATE INDEX `idx_proto_consistency_proto` ON `proto_consistency_runs` (`requirement_id`, `prototype_id`, `id` DESC);
CREATE INDEX `idx_automation_scenarios_project` ON `automation_scenarios` (`project_id`, `format`, `status`, `updated_at` DESC);
CREATE INDEX `idx_automation_scenario_revisions_scenario` ON `automation_scenario_revisions` (`scenario_id`, `version_no` DESC);
CREATE INDEX `idx_automation_case_links_scenario` ON `automation_case_links` (`scenario_id`);
CREATE INDEX `idx_automation_scenario_runs_project` ON `automation_scenario_runs` (`project_id`, `id` DESC);
CREATE INDEX `idx_automation_scenario_items_run` ON `automation_scenario_run_items` (`run_id`, `id`);
CREATE INDEX `idx_automation_scenario_items_scenario` ON `automation_scenario_run_items` (`scenario_id`, `id` DESC);
CREATE INDEX `idx_automation_scenario_attempts_item` ON `automation_scenario_attempts` (`run_item_id`, `attempt_no`);
CREATE INDEX `idx_automation_scenario_artifacts_attempt` ON `automation_scenario_artifacts` (`attempt_id`);
CREATE INDEX `idx_defects_external_no` ON `defects` (`project_id`, `external_no`);
CREATE INDEX `idx_defects_import_batch` ON `defects` (`import_batch_id`);
CREATE UNIQUE INDEX `idx_gitlab_connections_base_url` ON `gitlab_connections` (`base_url`);
CREATE INDEX `idx_gitlab_repositories_project` ON `gitlab_repositories` (`project_id`, `sync_enabled`);
CREATE INDEX `idx_gitlab_pushes_repo_time` ON `gitlab_pushes` (`repository_id`, `pushed_at` DESC, `id` DESC);
CREATE INDEX `idx_gitlab_pushes_time` ON `gitlab_pushes` (`pushed_at` DESC, `id` DESC);
CREATE INDEX `idx_gitlab_pushes_after` ON `gitlab_pushes` (`after_sha`);
CREATE INDEX `idx_gitlab_commits_sha` ON `gitlab_commits` (`repository_id`, `sha`);
CREATE INDEX `idx_gitlab_push_commits_commit` ON `gitlab_push_commits` (`commit_id`);
CREATE INDEX `idx_gitlab_push_files_path` ON `gitlab_push_files` (`push_id`, `path`);
CREATE INDEX `idx_regression_rules_project` ON `regression_rules` (`project_id`, `enabled`, `priority`);
CREATE INDEX `idx_regression_candidates_push` ON `regression_candidates` (`push_id`, `status`);
CREATE INDEX `idx_regression_candidates_project` ON `regression_candidates` (`project_id`, `status`, `id` DESC);
CREATE INDEX `idx_regression_batches_project` ON `regression_batches` (`project_id`, `id` DESC);
CREATE INDEX `idx_gitlab_sync_runs_repo` ON `gitlab_sync_runs` (`repository_id`, `id` DESC);
CREATE INDEX `idx_regression_candidates_tier` ON `regression_candidates` (`project_id`, `tier`, `status`);
CREATE INDEX `idx_point_paths_project` ON `requirement_point_paths` (`project_id`, `requirement_point_id`);
CREATE INDEX `idx_point_paths_point` ON `requirement_point_paths` (`requirement_point_id`);
CREATE INDEX `idx_automation_items_run` ON `automation_run_items` (`run_id`, `id`);
CREATE INDEX `idx_automation_items_asset` ON `automation_run_items` (`asset_id`, `id` DESC);
CREATE INDEX `idx_req_extract_tasks_case_gen` ON `requirement_extraction_tasks` (`kind`, `created_by_user_id`, `id` DESC);
CREATE UNIQUE INDEX `idx_req_extract_tasks_request_key` ON `requirement_extraction_tasks` (`request_key`);
CREATE INDEX `idx_req_extract_tasks_origin` ON `requirement_extraction_tasks` (`kind`, `origin`, `created_by_user_id`, `id` DESC);
CREATE INDEX `idx_cases_generation_task` ON `cases` (`generation_task_id`);
CREATE INDEX `idx_prototypes_endpoint` ON `prototypes` (`endpoint_id`);
CREATE INDEX `idx_case_ai_suggestions_case_source` ON `case_ai_suggestions` (`case_id`, `source`, `id` DESC);
CREATE INDEX `idx_exec_maintenance_case` ON `execution_case_maintenance_logs` (`round_id`, `case_id`, `id` DESC);
CREATE INDEX `idx_case_test_points_point` ON `case_test_points` (`test_point_id`, `case_id`);
CREATE INDEX `idx_case_test_points_project` ON `case_test_points` (`project_id`, `created_at`);
CREATE INDEX `idx_ai_tool_approvals_owner` ON `ai_tool_approvals` (`owner_user_id`, `status`, `id`);
CREATE INDEX `idx_ai_tool_approvals_project` ON `ai_tool_approvals` (`project_id`, `id` DESC);
CREATE INDEX `idx_records_version_case_latest` ON `exec_records` (`version_id`, `case_id`, `id` DESC);
CREATE INDEX `idx_cases_scenario` ON `cases` (`scenario_id`);
CREATE INDEX `idx_coverage_dispositions_requirement` ON `requirement_coverage_dispositions` (`requirement_id`);
CREATE UNIQUE INDEX `idx_req_extract_task_batches_key` ON `requirement_extraction_task_batches` (`task_id`, `batch_key`);
CREATE INDEX `idx_req_extract_task_batches_task` ON `requirement_extraction_task_batches` (`task_id`, `status`);
CREATE INDEX `idx_mcp_oauth_codes_code` ON `mcp_oauth_codes` (`code`);
CREATE INDEX `idx_mcp_oauth_tokens_user` ON `mcp_oauth_tokens` (`user_id`, `client_id`);
CREATE UNIQUE INDEX `idx_backfill_draft_pending` ON `execution_backfill_drafts` (`round_id`, `case_id`, `endpoint_id`);
CREATE INDEX `idx_backfill_draft_round` ON `execution_backfill_drafts` (`round_id`, `status`);
CREATE INDEX `idx_ai_usage_created` ON `ai_usage_log` (`created_at`);
CREATE INDEX `idx_ai_usage_model` ON `ai_usage_log` (`model`, `created_at`);
CREATE INDEX `idx_notification_reminder_dismissed_on` ON `notification_reminder_dismissals` (`dismissed_on`);
CREATE INDEX `idx_notifications_user_id` ON `notifications` (`user_id`, `id` DESC);
CREATE INDEX `idx_notification_round_dismissed_on` ON `notification_round_dismissals` (`dismissed_on`);
CREATE INDEX `idx_notifications_retention` ON `notifications` (`read_at`, `created_at`);
CREATE INDEX `idx_performance_scenarios_project` ON `performance_scenarios` (`project_id`);
CREATE INDEX `idx_performance_runs_project` ON `performance_runs` (`project_id`, `created_at`);
CREATE INDEX `idx_performance_runs_scenario` ON `performance_runs` (`scenario_id`, `created_at`);
CREATE INDEX `idx_api_definitions_project` ON `api_definitions` (`project_id`, `folder`);
CREATE INDEX `idx_org_members_user` ON `org_members` (`user_id`, `org_id`);
CREATE INDEX `idx_cases_module_deleted` ON `cases` (`module_id`, `deleted_at`);
CREATE INDEX `idx_cases_project_deleted_tags` ON `cases` (`project_id`, `deleted_at`, `tags`);
CREATE INDEX `idx_mock_scenarios_project` ON `mock_scenarios` (`project_id`);
CREATE INDEX `idx_mock_rules_scenario` ON `mock_rules` (`scenario_id`, `priority`);
CREATE INDEX `idx_case_reviews_project` ON `case_reviews` (`project_id`, `status`);
CREATE INDEX `idx_case_review_items_case` ON `case_review_items` (`case_id`);
CREATE INDEX `idx_mock_rules_definition` ON `mock_rules` (`definition_id`);
CREATE INDEX `idx_rounds_regression_defect` ON `rounds` (`regression_of_defect_id`);
CREATE INDEX `idx_api_keys_project` ON `api_keys` (`project_id`, `revoked_at`);
CREATE INDEX `idx_exec_records_executed_at` ON `exec_records` (`executed_at`);
CREATE INDEX `idx_defects_target_fix_date` ON `defects` (`target_fix_date`);
CREATE INDEX `idx_exec_records_executor` ON `exec_records` (`executor`);
CREATE INDEX `idx_automation_schedules_due` ON `automation_schedules` (`enabled`, `next_run_at`);

SET FOREIGN_KEY_CHECKS = 1;
