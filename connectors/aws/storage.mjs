// S3 protection state per bucket: default encryption and the public access block. Read-only.
// aws(...args) runs the AWS CLI and returns parsed JSON (relay/aws-access.mjs).
const notFound = (e, code) => new RegExp(code).test(String(e?.stderr ?? e?.message ?? ""));

export async function bucketProtection(names, aws) {
  const out = [];
  for (const bucket of names) {
    const row = { bucket, encryption: "unknown", kms: false, publicAccessBlocked: null };
    try {
      const rules = (await aws("s3api", "get-bucket-encryption", "--bucket", bucket)).ServerSideEncryptionConfiguration?.Rules ?? [];
      const alg = rules[0]?.ApplyServerSideEncryptionByDefault?.SSEAlgorithm;
      row.encryption = alg === "AES256" ? "SSE-S3" : alg?.startsWith("aws:kms") ? "SSE-KMS" : alg ? alg : "none";
      row.kms = Boolean(alg?.startsWith("aws:kms"));
    } catch (e) {
      if (notFound(e, "ServerSideEncryptionConfigurationNotFoundError")) row.encryption = "none";
    }
    try {
      const c = (await aws("s3api", "get-public-access-block", "--bucket", bucket)).PublicAccessBlockConfiguration ?? {};
      row.publicAccessBlocked = Boolean(c.BlockPublicAcls && c.IgnorePublicAcls && c.BlockPublicPolicy && c.RestrictPublicBuckets);
    } catch (e) {
      if (notFound(e, "NoSuchPublicAccessBlockConfiguration")) row.publicAccessBlocked = false;
    }
    out.push(row);
  }
  return out;
}
