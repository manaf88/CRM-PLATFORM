import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

/**
 * Finance errors carry the request's correlation id, so a user's screenshot
 * leads straight to the audit entries. Anything unexpected becomes a plain
 * 500 — no stack, no SQL, no amounts in the body; the details go to the log
 * under the same id.
 */
@Catch()
export class FinanceExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Finance');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request & { correlationId?: string }>();
    const response = http.getResponse<Response>();
    const correlationId = request.correlationId ?? null;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();

      response.status(status).json({
        ...(typeof body === 'string'
          ? { statusCode: status, message: body }
          : (body as Record<string, unknown>)),
        correlationId,
      });

      return;
    }

    this.logger.error(
      `Unhandled finance error [${correlationId}]`,
      exception instanceof Error ? exception.stack : String(exception),
    );

    response.status(500).json({
      statusCode: 500,
      error: 'Internal Server Error',
      message:
        'Something went wrong. Quote the correlation id when reporting it.',
      correlationId,
    });
  }
}
