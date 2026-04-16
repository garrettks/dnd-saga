import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import jwt from 'jsonwebtoken';
import jwksClient from 'jwks-rsa';

// ---------------------------------------------------------------------------
// Local dev bypass
// ---------------------------------------------------------------------------
// Set LOCAL_AUTH_BYPASS=true in .env to skip JWT verification entirely.
// Every request is treated as the user defined by LOCAL_AUTH_* vars.
// Never enable this in production.
// ---------------------------------------------------------------------------

const LOCAL_BYPASS = process.env.LOCAL_AUTH_BYPASS === 'true';

// ---------------------------------------------------------------------------
// Local JWT (AUTH_PROVIDER=local)
// ---------------------------------------------------------------------------
// Tokens are HS256-signed with JWT_SECRET. Payload shape matches Cognito id
// tokens ({ sub, email, name }) so the rest of the app is unaware.
// ---------------------------------------------------------------------------

const LOCAL_JWT = process.env.AUTH_PROVIDER === 'local';

const jwks = jwksClient({
  jwksUri: `https://cognito-idp.${process.env.AWS_REGION ?? 'us-east-1'}.amazonaws.com/${process.env.COGNITO_USER_POOL_ID}/.well-known/jwks.json`,
  cache: true,
  rateLimit: true,
});

function getSigningKey(kid: string): Promise<string> {
  return new Promise((resolve, reject) => {
    jwks.getSigningKey(kid, (err, key) => {
      if (err) return reject(err);
      resolve(key!.getPublicKey());
    });
  });
}

export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (LOCAL_BYPASS) {
    req.user = {
      userId: process.env.LOCAL_AUTH_USER_ID ?? '00000000-0000-0000-0000-000000000001',
      email: process.env.LOCAL_AUTH_USER_EMAIL ?? 'dev@example.com',
      displayName: process.env.LOCAL_AUTH_DISPLAY_NAME ?? 'Dev User',
    };
    return next();
  }

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization header' });
    return;
  }

  const token = authHeader.slice(7);

  // Local HS256 path
  if (LOCAL_JWT) {
    try {
      const payload = jwt.verify(token, process.env.JWT_SECRET!, {
        algorithms: ['HS256'],
      }) as jwt.JwtPayload;
      req.user = {
        userId: payload.sub!,
        email: payload.email as string,
        displayName: (payload.name ?? payload.email) as string,
      };
      return next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
  }

  // Cognito JWKS path
  try {
    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || typeof decoded === 'string') {
      res.status(401).json({ error: 'Invalid token' });
      return;
    }

    const signingKey = await getSigningKey(decoded.header.kid!);
    const payload = jwt.verify(token, signingKey, {
      algorithms: ['RS256'],
    }) as jwt.JwtPayload;

    req.user = {
      userId: payload.sub!,
      email: payload.email as string,
      displayName: (payload.name ?? payload.email) as string,
    };

    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}
