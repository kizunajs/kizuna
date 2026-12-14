import { sign, type KeyObject } from 'node:crypto';

const encodeSegment = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * Signs a JWT with ES256 for an elliptic curve key, or RS256 for an RSA key.
 */
export const signJwt = ({ header, claims, key }: { header: object; claims: object; key: KeyObject }): string => {
    const unsigned = `${encodeSegment(header)}.${encodeSegment(claims)}`;
    const signature = sign('sha256', Buffer.from(unsigned), {
        key,
        dsaEncoding: 'ieee-p1363',
    });
    return `${unsigned}.${signature.toString('base64url')}`;
};
