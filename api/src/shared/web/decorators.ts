import { SetMetadata } from '@nestjs/common';

export const PUBLIC_ROUTE = 'seats:public';
export const ALLOW_WHILE_PASSWORD_CHANGE = 'seats:allowWhilePasswordChange';
export const USER_THROTTLE = 'seats:userThrottle';

export type UserThrottleRule = 'createEvent' | 'seats' | 'adminWrite';

/** Route needs no token; a sent token is still checked, except under `/auth/*` (R§3 step 3). */
export const Public = () => SetMetadata(PUBLIC_ROUTE, true);
/** Route stays open while `mustChangePassword` is true (R§3 step 4). */
export const AllowWhilePasswordChange = () => SetMetadata(ALLOW_WHILE_PASSWORD_CHANGE, true);
/** Per-user limit of R§11 applied by UserThrottleGuard (R§3 step 5). */
export const UserThrottle = (rule: UserThrottleRule) => SetMetadata(USER_THROTTLE, rule);
