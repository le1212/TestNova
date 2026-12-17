import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { AI_ATTACH_DIR } from '../src/db/connection.js';
import { normalizeMessagesForAPI, MAX_IMAGE_MESSAGES_IN_CONTEXT } from '../src/ai/images.js';
import { aiChatImages } from '../src/db/migrations/037-ai-chat-images.js';
import type { ChatMessage, WireContentPart } from '../src/ai/types.js';

const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function writeTempImage(name: string): string {
  const key = `test_${name}.png`;
  writeFileSync(join(AI_ATTACH_DIR, key), ONE_PX_PNG);
  return key;
}

function imageMessage(id: number, storageKey: string, content: string): ChatMessage {
  return { role: 'user', content, images: [{ id, storage_key: storageKey, mime: 'image/png' }] };
}

function partTypes(content: unknown): string[] {
  return Array.isArray(content) ? (content as WireContentPart[]).map((part) => part.type) : [];
}

test('normalizeMessagesForAPI keeps text-only messages as plain strings', async () => {
  const result = await normalizeMessagesForAPI([
    { role: 'system', content: '系统提示' },
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '在的' },
  ]);

  assert.equal(result.hasImages, false);
  assert.equal(result.messages[1].content, '你好');
  assert.equal(result.messages[2].content, '在的');
});

test('normalizeMessagesForAPI inlines image as base64 data URL content parts', async () => {
  const key = writeTempImage('inline');
  try {
    const result = await normalizeMessagesForAPI([imageMessage(9001, key, '看下这张截图')]);

    assert.equal(result.hasImages, true);
    const content = result.messages[0].content as WireContentPart[];
    assert.deepEqual(partTypes(content), ['text', 'image_url']);
    assert.equal(content[0].type === 'text' && content[0].text, '看下这张截图');
    const imageUrl = content[1].type === 'image_url' ? content[1].image_url.url : '';
    assert.match(imageUrl, /^data:image\/png;base64,/);
  } finally {
    unlinkSync(join(AI_ATTACH_DIR, key));
  }
});

test('normalizeMessagesForAPI only inlines the most recent image messages', async () => {
  const count = MAX_IMAGE_MESSAGES_IN_CONTEXT + 1;
  const keys = Array.from({ length: count }, (_, index) => writeTempImage(`recent_${index}`));
  try {
    const messages = keys.map((key, index) => imageMessage(9100 + index, key, `第 ${index + 1} 张`));
    const result = await normalizeMessagesForAPI(messages);

    assert.equal(result.hasImages, true);
    assert.match(String(result.messages[0].content), /此前随消息发送了 1 张图片/);
    for (let index = 1; index < count; index++) {
      assert.equal(partTypes(result.messages[index].content).includes('image_url'), true);
    }
  } finally {
    keys.forEach((key) => unlinkSync(join(AI_ATTACH_DIR, key)));
  }
});

test('normalizeMessagesForAPI degrades gracefully when the image file is missing', async () => {
  const result = await normalizeMessagesForAPI([imageMessage(9200, 'not_exists_9200.png', '看图')]);

  assert.equal(result.hasImages, false);
  assert.equal(typeof result.messages[0].content, 'string');
  assert.match(String(result.messages[0].content), /图片附件读取失败或已删除/);
});

test('ai-chat-images migration creates the attachment table and message column for legacy databases', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY);
      CREATE TABLE projects (id INTEGER PRIMARY KEY);
      CREATE TABLE ai_work_tasks (id INTEGER PRIMARY KEY);
      CREATE TABLE ai_work_messages (
        id INTEGER PRIMARY KEY,
        task_id INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        tool_calls TEXT NOT NULL DEFAULT '[]'
      );
    `);

    aiChatImages.up(db);

    const columns = db.prepare(`PRAGMA table_info("ai_work_messages")`).all() as { name: string }[];
    assert.equal(columns.some((column) => column.name === 'attachments'), true);
    const table = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ai_attachments'`).get();
    assert.ok(table);
    db.prepare(`INSERT INTO users (id) VALUES (1)`).run();
    db.prepare(
      `INSERT INTO ai_attachments (owner_user_id, storage_key, original_name, mime, size) VALUES (1, 'k.png', 'a.png', 'image/png', 10)`
    ).run();
    assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ai_attachments`).get().count, 1);
  } finally {
    db.close();
  }
});

test('AI attachment directory is initialized at startup', () => {
  assert.equal(existsSync(AI_ATTACH_DIR), true);
});
