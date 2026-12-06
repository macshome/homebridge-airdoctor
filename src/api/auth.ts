import Cognito from 'amazon-cognito-identity-js';
import type { ServerClock } from './clock.js';
import { CLIENT_ID, USER_POOL_ID } from './constants.js';

export class AuthError extends Error {
  fatal = false;
}

export interface Tokens {
  accessToken: string;
  idToken: string;
  /** Unix seconds when the id/access tokens expire. */
  expiresAt: number;
}

/**
 * Logs in with Cognito SRP, the same way the AirDoctor app does. (The REST auth/login endpoint only
 * emails a one-time code.) Tokens are kept in memory and refreshed with the refresh token, falling
 * back to a full login when the refresh token is no longer accepted.
 */
export class CognitoAuth {
  private readonly pool = new Cognito.CognitoUserPool({ UserPoolId: USER_POOL_ID, ClientId: CLIENT_ID });
  private user?: Cognito.CognitoUser;
  private session?: Cognito.CognitoUserSession;
  private inflight?: Promise<Tokens>;

  constructor(private readonly email: string, private readonly password: string, private readonly clock?: ServerClock) {}

  /** Returns tokens valid for at least `minValidSeconds` more, refreshing or logging in as needed. */
  async tokens(minValidSeconds = 300, force = false): Promise<Tokens> {
    const current = this.session && toTokens(this.session);
    if (!force && current && current.expiresAt - (this.clock?.now() ?? Date.now()) / 1000 > minValidSeconds) return current;
    this.inflight ??= this.renew().finally(() => { this.inflight = undefined; });
    return this.inflight;
  }

  private async renew(): Promise<Tokens> {
    if (this.session && this.user) {
      try {
        this.session = await this.refresh(this.user, this.session.getRefreshToken());
        return toTokens(this.session);
      } catch {
        // Refresh token expired or revoked: log in again below.
      }
    }
    this.session = await this.login();
    return toTokens(this.session);
  }

  private login(): Promise<Cognito.CognitoUserSession> {
    const user = new Cognito.CognitoUser({ Username: this.email, Pool: this.pool });
    this.user = user;
    const details = new Cognito.AuthenticationDetails({ Username: this.email, Password: this.password });
    return new Promise((resolve, reject) => user.authenticateUser(details, {
      onSuccess: resolve,
      onFailure: (err: Error & { code?: string }) => {
        const e = new AuthError(`AirDoctor login failed: ${String(err?.message ?? err).replace(/\.+$/, '')}`);
        // Wrong email or password: retrying won't help and could lock the account.
        e.fatal = err?.code === 'NotAuthorizedException' || err?.code === 'UserNotFoundException';
        reject(e);
      },
      newPasswordRequired: () => reject(new Error('AirDoctor login needs a new password; set one in the AirDoctor app')),
      mfaRequired: () => reject(new Error('AirDoctor login asked for MFA, which this plugin does not support')),
      totpRequired: () => reject(new Error('AirDoctor login asked for MFA, which this plugin does not support')),
    }));
  }

  private refresh(user: Cognito.CognitoUser, token: Cognito.CognitoRefreshToken): Promise<Cognito.CognitoUserSession> {
    return new Promise((resolve, reject) => user.refreshSession(token, (err: Error | null, s: Cognito.CognitoUserSession) => (err ? reject(err) : resolve(s))));
  }
}

function toTokens(s: Cognito.CognitoUserSession): Tokens {
  return {
    accessToken: s.getAccessToken().getJwtToken(),
    idToken: s.getIdToken().getJwtToken(),
    expiresAt: Math.min(s.getAccessToken().getExpiration(), s.getIdToken().getExpiration()),
  };
}
