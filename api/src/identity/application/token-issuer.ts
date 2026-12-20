export interface TokenClaims {
  sub: string;
  role: 'USER' | 'ADMIN';
  tv: number;
}

export interface TokenIssuer {
  issue(claims: TokenClaims): Promise<string>;
}
