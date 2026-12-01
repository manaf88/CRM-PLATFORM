import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';

import { RequestUser } from '../../auth/types/request-user.type';
import { financeErrors } from '../common/finance-errors';
import { FinanceAction } from '../enums/finance-action.enum';
import { FinanceAccess, FinanceAccessService } from './finance-access.service';

const FINANCE_ACTION_KEY = 'finance_action';

/**
 * The action a route performs. A finance route without one is refused:
 * default deny, so a forgotten decorator cannot open a door.
 */
export const FinanceRoute = (action: FinanceAction | 'SELF') =>
  SetMetadata(FINANCE_ACTION_KEY, action);

type FinanceRequest = Request & {
  user?: RequestUser;
  financeAccess?: FinanceAccess;
  correlationId?: string;
};

/** The caller's finance rights, resolved by the guard. */
export const CurrentFinanceAccess = createParamDecorator(
  (_data: unknown, context: ExecutionContext): FinanceAccess =>
    context.switchToHttp().getRequest<FinanceRequest>()
      .financeAccess as FinanceAccess,
);

/** The id that ties this request's audit entries and errors together. */
export const CorrelationId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string =>
    context.switchToHttp().getRequest<FinanceRequest>().correlationId as string,
);

const CORRELATION_ID = /^[A-Za-z0-9._:-]{1,64}$/;

/**
 * Finance access, and nothing else: no platform-admin bypass and no client
 * role counts. Checks the route's action is granted for at least one unit;
 * whether a particular record's unit is in reach is checked by the service,
 * which knows the record.
 */
@Injectable()
export class FinanceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly accessService: FinanceAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<FinanceRequest>();
    const response = http.getResponse<Response>();

    const sent = request.header('x-correlation-id');
    request.correlationId =
      sent && CORRELATION_ID.test(sent) ? sent : randomUUID();
    response.setHeader('X-Correlation-Id', request.correlationId);

    const user = request.user;

    if (!user) {
      return false;
    }

    const action = this.reflector.getAllAndOverride<FinanceAction | 'SELF'>(
      FINANCE_ACTION_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!action) {
      throw financeErrors.forbidden('This finance route has no permission set');
    }

    const access = await this.accessService.resolve(user);
    request.financeAccess = access;

    // Only "what may I do" — answered for anybody signed in, even with no rights.
    if (action === 'SELF') {
      return true;
    }

    if (!access.can(action)) {
      throw financeErrors.forbidden(
        'You do not have the finance permission for this action',
        { action },
      );
    }

    return true;
  }
}
