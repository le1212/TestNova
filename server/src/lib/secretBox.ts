/** 集成凭据加密：AES-256-GCM，密文格式 v1:iv:tag:cipher，密钥来自环境变量或本地密钥文件。 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface SecretBox {
  encrypt(value: string): string;
  decrypt(payload: string): string;
}

const VERSION = 'v1';

/** 用任意密钥材料派生出稳定的 256 位密钥；同一材料必须能解开历史密文。 */
export function createSecretBox(keyMaterial: string): SecretBox {
  const material = String(keyMaterial || '').trim();
  if (!material) throw new Error('加密密钥不能为空');
  const key = createHash('sha256').update(material, 'utf8').digest();
  return {
    encrypt(value: string): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
      return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join(':');
    },
    decrypt(payload: string): string {
      const parts = String(payload || '').split(':');
      if (parts.length !== 4 || parts[0] !== VERSION) throw new Error('密文格式不正确');
      const [, iv, tag, ciphertext] = parts;
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
    },
  };
}

/**
 * 默认密钥解析顺序：TCM_SECRET_KEY > TCM_SECRET_KEY_FILE > data/.secret-key（首次自动生成）。
 * 自动生成的文件使用 0600 权限；密钥变更会导致历史 Token 无法解密，调用方需要给出重新保存的提示。
 */
function resolveKeyMaterial(): string {
  const envKey = process.env.TCM_SECRET_KEY?.trim();
  if (envKey) return envKey;
  const file = process.env.TCM_SECRET_KEY_FILE?.trim() || join(process.cwd(), 'data', '.secret-key');
  if (existsSync(file)) {
    const stored = readFileSync(file, 'utf8').trim();
    if (!stored) throw new Error(`密钥文件为空：${file}`);
    return stored;
  }
  mkdirSync(dirname(file), { recursive: true });
  const generated = randomBytes(32).toString('hex');
  writeFileSync(file, generated, { mode: 0o600 });
  return generated;
}

let defaultBox: SecretBox | null = null;

/** 延迟初始化：只有真正使用 GitLab 集成时才落地密钥文件。 */
export function getSecretBox(): SecretBox {
  if (!defaultBox) defaultBox = createSecretBox(resolveKeyMaterial());
  return defaultBox;
}

/** 凭据展示掩码：只暴露首尾各 4 位，短凭据整体隐藏。 */
export function maskSecret(value: string): string {
  const text = String(value || '');
  if (!text) return '';
  if (text.length <= 8) return '****';
  return `${text.slice(0, 4)}...${text.slice(-4)}`;
}
