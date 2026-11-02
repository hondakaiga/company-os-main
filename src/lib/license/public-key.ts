/**
 * 有料オプションの鍵を確かめるための公開用の鍵（ADR 0030）。全社共通（会社ごとの値ではない）。
 *
 * 対になる署名用の秘密の鍵は、提供する側の Mac の `.license/license-signing-key.pem`（git 管理外）にだけある。
 * 作り直したときは、ここを `npm run license:keygen` が表示する値に替え、全社の鍵を発行し直す。
 */
export const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA73XqJDt2UmwRbAF/rfLqqC7rmK4Yp0/Dd7VYaV091Wo=
-----END PUBLIC KEY-----
`
