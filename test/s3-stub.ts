/**
 * Enough of S3 to hold a backup, in memory: PUT, GET, DELETE and a paged list.
 *
 * It works out the SigV4 signature of what actually *arrived* and answers 403
 * when that is not the one it was sent, as R2 does. A signature that does not
 * cover the request — a header fetch added, a query in the wrong order — is
 * the way this client has to break, and a stub that accepted anything would
 * never show it.
 */
import { createHash, createHmac } from "node:crypto";

export const CONNECTION = {
  access_key_id: "TESTACCESSKEYID",
  secret_access_key: "test-secret-access-key-0000",
  bucket: "backups",
};

const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const mac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

export function startS3(pageSize = 1000) {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  /** Set to change bytes on the way in, the way a bad disk would. */
  const fault = { corrupt: false };

  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = new Uint8Array(await req.arrayBuffer());
      const denied = verify(req, body);
      if (denied) return error(403, denied);

      const url = new URL(req.url);
      const [, bucket, ...rest] = url.pathname.split("/");
      if (bucket !== CONNECTION.bucket) return error(404, "The specified bucket does not exist.");
      const key = decodeURIComponent(rest.join("/"));

      if (!key) return list(url);
      if (req.method === "PUT") {
        // R2 refuses an upload that does not say how long it is.
        if (!req.headers.get("content-length")) return error(411, "You must provide the Content-Length header.");
        const kept = body.slice();
        if (fault.corrupt) kept[Math.floor(kept.length / 2)]! ^= 0xff;
        objects.set(key, kept);
        return new Response(null, { status: 200 });
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }
      const found = objects.get(key);
      return found ? new Response(found) : error(404, "The specified key does not exist.");
    },
  });

  function list(url: URL): Response {
    const prefix = url.searchParams.get("prefix") ?? "";
    const from = Number(url.searchParams.get("continuation-token")?.replace("page/", "") ?? 0);
    const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const page = keys.slice(from, from + pageSize);
    const more = from + pageSize < keys.length;
    return new Response(
      `<?xml version="1.0"?><ListBucketResult><IsTruncated>${more}</IsTruncated>` +
        page.map((k) => `<Contents><Key>${k}</Key><Size>${objects.get(k)!.length}</Size></Contents>`).join("") +
        // A slash, so a token that is not encoded into the signature is caught.
        (more ? `<NextContinuationToken>page/${from + pageSize}</NextContinuationToken>` : "") +
        `</ListBucketResult>`,
    );
  }

  return {
    objects,
    fault,
    connection: { ...CONNECTION, endpoint: `http://127.0.0.1:${server.port}` },
    stop: () => server.stop(true),
  };
}

function verify(req: Request, body: Uint8Array): string | null {
  const auth = req.headers.get("authorization") ?? "";
  const [, scope, signed, signature] =
    auth.match(/^AWS4-HMAC-SHA256 Credential=[^/]+\/([^,]+), SignedHeaders=([^,]+), Signature=(\w+)$/) ?? [];
  if (!scope || !signed || !signature) return "Missing or malformed authorization.";
  if (req.headers.get("x-amz-content-sha256") !== sha(body)) return "The body does not match its hash.";

  const url = new URL(req.url);
  const canonical = [
    req.method,
    url.pathname,
    url.search.slice(1).split("&").filter(Boolean).sort().join("&"),
    ...signed.split(";").map((h) => `${h}:${req.headers.get(h) ?? ""}`),
    "",
    signed,
    sha(body),
  ].join("\n");
  const [date, region, service] = scope.split("/");
  const key = [date!, region!, service!, "aws4_request"].reduce<string | Buffer>(
    (k, part) => mac(k, part),
    `AWS4${CONNECTION.secret_access_key}`,
  );
  const expected = mac(
    key,
    ["AWS4-HMAC-SHA256", req.headers.get("x-amz-date"), scope, sha(canonical)].join("\n"),
  ).toString("hex");
  return expected === signature ? null : "The request signature we calculated does not match.";
}

const error = (status: number, message: string) =>
  new Response(`<Error><Message>${message}</Message></Error>`, { status });
