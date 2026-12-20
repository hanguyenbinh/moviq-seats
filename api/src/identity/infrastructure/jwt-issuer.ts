import { JwtService } from '@nestjs/jwt';
import { TokenClaims, TokenIssuer } from '../application/token-issuer';

/** HS256, 12 h, claims sub, role, tv (R§10). */
export class JwtIssuer implements TokenIssuer {
  private readonly jwt: JwtService;

  constructor(secret: string) {
    this.jwt = new JwtService({ secret, signOptions: { algorithm: 'HS256', expiresIn: '12h' } });
  }

  issue(claims: TokenClaims): Promise<string> {
    return this.jwt.signAsync({ sub: claims.sub, role: claims.role, tv: claims.tv });
  }
}
