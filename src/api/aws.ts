import crypto from 'node:crypto';
import { CognitoIdentityClient, GetCredentialsForIdentityCommand, GetIdCommand } from '@aws-sdk/client-cognito-identity';
import { AttachPolicyCommand, IoTClient } from '@aws-sdk/client-iot';
import { IDENTITY_POOL_ID, IOT_HOST, IOT_POLICY, REGION, USER_POOL_ID } from './constants.js';

export interface AwsCredentials {
  identityId: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  expiration: Date;
}

const identity = new CognitoIdentityClient({ region: REGION });

/** Temporary AWS credentials (about one hour) from the identity pool, which takes the Cognito id token. */
export async function getAwsCredentials(idToken: string): Promise<AwsCredentials> {
  const Logins = { [`cognito-idp.${REGION}.amazonaws.com/${USER_POOL_ID}`]: idToken };
  const { IdentityId } = await identity.send(new GetIdCommand({ IdentityPoolId: IDENTITY_POOL_ID, Logins }));
  if (!IdentityId) throw new Error('identity pool returned no identity id');
  const { Credentials: c } = await identity.send(new GetCredentialsForIdentityCommand({ IdentityId, Logins }));
  if (!c?.AccessKeyId || !c.SecretKey || !c.SessionToken) throw new Error('identity pool returned no credentials');
  return {
    identityId: IdentityId,
    accessKeyId: c.AccessKeyId,
    secretAccessKey: c.SecretKey,
    sessionToken: c.SessionToken,
    expiration: c.Expiration ?? new Date(Date.now() + 55 * 60_000),
  };
}

/** The app attaches the IoT policy to the identity on every login. Needed once for a new account. */
export async function attachIotPolicy(c: AwsCredentials, clockOffsetMs = 0): Promise<void> {
  const iot = new IoTClient({ region: REGION, credentials: c, systemClockOffset: clockOffsetMs });
  await iot.send(new AttachPolicyCommand({ policyName: IOT_POLICY, target: c.identityId }));
}

/** SigV4-presigned MQTT-over-WebSocket URL. AWS IoT wants the security token added after signing. */
export function presignIotUrl(c: Pick<AwsCredentials, 'accessKeyId' | 'secretAccessKey' | 'sessionToken'>, now = new Date(), host = IOT_HOST): string {
  const hmac = (k: crypto.BinaryLike, d: string) => crypto.createHmac('sha256', k).update(d).digest();
  const sha = (d: string) => crypto.createHash('sha256').update(d).digest('hex');
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${REGION}/iotdevicegateway/aws4_request`;
  const query = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${c.accessKeyId}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-SignedHeaders', 'host'],
  ].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const canonical = ['GET', '/mqtt', query, `host:${host}\n`, 'host', sha('')].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, date), REGION), 'iotdevicegateway'), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  return `wss://${host}/mqtt?${query}&X-Amz-Signature=${signature}&X-Amz-Security-Token=${encodeURIComponent(c.sessionToken)}`;
}
