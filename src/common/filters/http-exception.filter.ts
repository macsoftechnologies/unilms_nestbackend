import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';
    let error = 'Internal Server Error';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();

      if (typeof res === 'string') {
        message = res;
      } else if (typeof res === 'object' && res !== null) {
        const resObj = res as Record<string, any>;
        message = resObj.message || exception.message;
        error = resObj.error || error;
      }
    } else if (exception instanceof Error) {
      const known = mapDatabaseError(exception);
      if (known) {
        status = known.status;
        message = known.message;
        error = known.error;
      } else {
        // Never send internal details (SQL, stack, file paths) to the client.
        message = 'Something went wrong. Please try again.';
        this.logger.error(`Unhandled Exception: ${exception.message}`, exception.stack);
      }
    }

    // Format validation error arrays into human-friendly strings if needed
    const formattedMessage = Array.isArray(message) ? message.join('; ') : message;

    response.status(status).json({
      success: false,
      statusCode: status,
      message: formattedMessage,
      error,
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }
}


/** Turns common database errors into clear client errors instead of a 500 with internals. */
function mapDatabaseError(e: Error): { status: number; message: string; error: string } | null {
  const code = (e as any)?.code as string | undefined;
  const text = e.message || '';
  if (code === 'P2023' || text.includes('22P02') || /invalid input syntax for type uuid/i.test(text)) {
    return { status: HttpStatus.BAD_REQUEST, message: 'One of the IDs in this request is not valid.', error: 'Bad Request' };
  }
  if (code === 'P2025') return { status: HttpStatus.NOT_FOUND, message: 'The record was not found.', error: 'Not Found' };
  if (code === 'P2002') return { status: HttpStatus.CONFLICT, message: 'A record with these details already exists.', error: 'Conflict' };
  if (code === 'P2003') return { status: HttpStatus.BAD_REQUEST, message: 'A linked record does not exist or is still in use.', error: 'Bad Request' };
  return null;
}
