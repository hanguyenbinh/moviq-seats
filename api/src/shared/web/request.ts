import { AuthUser } from '../application/authenticator';

/** Fields the pipeline adds to each request (R§3): `requestId` (server UUIDv7) and `user` after JwtAuthGuard. */
export interface SeatsRequestFields {
  requestId: string;
  user?: AuthUser;
}
