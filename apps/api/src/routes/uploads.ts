import type { FastifyInstance } from 'fastify';
import { HttpError } from '../lib/errors';
import { getStorage } from '../services/storage';

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const INVALID_FILE_MESSAGE = '仅支持 png/jpg/jpeg/webp 且不超过 5MB';

const ALLOWED_TYPES: Record<string, string[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
};

// 文件头魔数校验：mimetype/扩展名来自客户端可伪造，必须校验真实字节
// （防伪造扩展名的 HTML/脚本被存为图片后借站点域名直开——xss/content-sniffing 防线）
function matchesMagicNumber(mimeType: string, buffer: Buffer): boolean {
  if (mimeType === 'image/png') {
    const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return buffer.length >= 8 && PNG_SIGNATURE.every((byte, index) => buffer[index] === byte);
  }
  if (mimeType === 'image/jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.length >= 12 &&
      buffer.toString('latin1', 0, 4) === 'RIFF' &&
      buffer.toString('latin1', 8, 12) === 'WEBP'
    );
  }
  return false;
}

export function uploadRoutes(app: FastifyInstance) {
  app.post('/api/uploads', { preHandler: [app.authenticate] }, async (request) => {
    const part = await request.file();

    if (!part) {
      throw new HttpError(400, 'INVALID_FILE', INVALID_FILE_MESSAGE);
    }

    if (part.fieldname !== 'file') {
      throw new HttpError(400, 'INVALID_FILE', INVALID_FILE_MESSAGE);
    }

    const extension = part.filename.includes('.') ? (part.filename.split('.').pop() ?? '').toLowerCase() : '';
    const allowedExtensions = ALLOWED_TYPES[part.mimetype];

    if (!allowedExtensions || !allowedExtensions.includes(extension)) {
      throw new HttpError(400, 'INVALID_FILE', INVALID_FILE_MESSAGE);
    }

    const buffer = await part.toBuffer();
    if (part.file.truncated || buffer.length > MAX_FILE_SIZE) {
      throw new HttpError(400, 'INVALID_FILE', INVALID_FILE_MESSAGE);
    }

    // 真实字节与声明类型不符 → 拒绝（伪装成图片的其他内容一律拦截）
    if (!matchesMagicNumber(part.mimetype, buffer)) {
      throw new HttpError(400, 'INVALID_FILE', INVALID_FILE_MESSAGE);
    }

    const storage = await getStorage();
    const result = await storage.save(buffer, {
      filename: part.filename,
      mimeType: part.mimetype,
    });

    return { url: result.url, key: result.key };
  });
}
