import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { ZodError, ZodType } from 'zod';

/** 与 Elpis 一致的响应包装：{ success, data } / { success: false, code, message }。 */
export const ok = <T>(data: T) => ({ success: true as const, data });

export class ApiError extends HttpException {
  constructor(
    status: number,
    readonly code: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message, status);
  }

  static badRequest(message: string, details?: unknown) {
    return new ApiError(HttpStatus.BAD_REQUEST, 40001, message, details);
  }

  static notFound(message: string) {
    return new ApiError(HttpStatus.NOT_FOUND, 40401, message);
  }

  static tooMany(message: string) {
    return new ApiError(HttpStatus.TOO_MANY_REQUESTS, 42901, message);
  }
}

export function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw ApiError.badRequest(
      result.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; '),
    );
  }
  return result.data;
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ApiError');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof ApiError) {
      res.status(exception.getStatus()).json({
        success: false,
        code: exception.code,
        message: exception.message,
        ...(exception.details !== undefined ? { details: exception.details } : {}),
      });
      return;
    }
    if (exception instanceof ZodError) {
      res.status(400).json({ success: false, code: 40001, message: exception.message });
      return;
    }
    // multer 的限制错误（文件过大、文件过多）
    const multerCode = (exception as { code?: string })?.code;
    if (typeof multerCode === 'string' && multerCode.startsWith('LIMIT_')) {
      const message =
        multerCode === 'LIMIT_FILE_SIZE'
          ? '单个文件超过大小限制'
          : multerCode === 'LIMIT_FILE_COUNT' || multerCode === 'LIMIT_UNEXPECTED_FILE'
            ? '单次上传的文件数量超过限制'
            : `上传被拒绝：${multerCode}`;
      res.status(413).json({ success: false, code: 41301, message });
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      res.status(status).json({ success: false, code: status * 100 + 1, message: exception.message });
      return;
    }

    this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
    res.status(500).json({ success: false, code: 50001, message: 'Internal server error' });
  }
}
