import { Injectable } from '@nestjs/common';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const UPLOAD_URL_SECONDS = 5 * 60;
/** Short on purpose: a download link that leaks (chat, browser history) stops working quickly. */
const DOWNLOAD_URL_SECONDS = 60;

const client = (endpoint: string | undefined) =>
  new S3Client({
    region: process.env.AWS_REGION ?? 'eu-central-1',
    endpoint: endpoint || undefined,
    forcePathStyle: true, // Floci (and MinIO) serve buckets by path
  });

/**
 * S3 for patient documents. Every object is stored with SSE-KMS (this service's KMS key), and
 * the bucket blocks public access. Two clients:
 *   - internal (S3_ENDPOINT, e.g. http://floci:4566): head/get/put/delete from this service
 *   - public (S3_PUBLIC_ENDPOINT, e.g. http://localhost:4566): only to SIGN urls for the
 *     browser, because the host is part of the signature and must be reachable by the client
 */
@Injectable()
export class Storage {
  private readonly bucket =
    process.env.DOCUMENTS_BUCKET ?? 'fake-hospital-documents';
  private readonly kmsKeyId = process.env.S3_KMS_KEY_ID;
  private readonly internal = client(process.env.S3_ENDPOINT);
  private readonly publicSigner = client(
    process.env.S3_PUBLIC_ENDPOINT ?? process.env.S3_ENDPOINT,
  );

  private get sse() {
    return {
      ServerSideEncryption: 'aws:kms' as const,
      ...(this.kmsKeyId ? { SSEKMSKeyId: this.kmsKeyId } : {}),
    };
  }

  /**
   * PUT url for one upload. Type, size and encryption are part of the signature, so the client
   * can't upload something else than what was announced; it must send the returned headers.
   */
  async uploadUrl(key: string, contentType: string, sizeBytes: number) {
    const url = await getSignedUrl(
      this.publicSigner,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: sizeBytes,
        ...this.sse,
      }),
      { expiresIn: UPLOAD_URL_SECONDS },
    );
    const headers: Record<string, string> = {
      'content-type': contentType,
      'x-amz-server-side-encryption': 'aws:kms',
      ...(this.kmsKeyId
        ? { 'x-amz-server-side-encryption-aws-kms-key-id': this.kmsKeyId }
        : {}),
    };
    return {
      url,
      method: 'PUT',
      headers,
      expiresInSeconds: UPLOAD_URL_SECONDS,
    };
  }

  /** GET url; the file downloads under a neutral name, not the original one. */
  async downloadUrl(key: string, fileName: string) {
    const url = await getSignedUrl(
      this.publicSigner,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: `attachment; filename="${fileName.replace(/[^\w.-]/g, '_')}"`,
      }),
      { expiresIn: DOWNLOAD_URL_SECONDS },
    );
    return { url, expiresInSeconds: DOWNLOAD_URL_SECONDS };
  }

  /** Same as put, into another bucket (downtime snapshots live apart from patient documents). */
  async putTo(bucket: string, key: string, body: Buffer, contentType: string) {
    await this.internal.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ...this.sse,
      }),
    );
  }

  async put(key: string, body: Buffer, contentType: string) {
    await this.internal.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ...this.sse,
      }),
    );
  }

  /** Size of the stored object, or null if nothing was uploaded. */
  async size(key: string): Promise<number | null> {
    try {
      const head = await this.internal.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return head.ContentLength ?? null;
    } catch (error) {
      if ((error as { name?: string }).name === 'NotFound') return null;
      throw error;
    }
  }

  async read(key: string): Promise<Buffer> {
    const out = await this.internal.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    return Buffer.from(await out.Body!.transformToByteArray());
  }

  async delete(key: string) {
    await this.internal.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }
}

/**
 * What the first bytes say the file is (the browser's content type and the file name can be
 * anything). Only PDF, JPEG and PNG are accepted.
 */
export function sniffType(
  head: Buffer,
): 'application/pdf' | 'image/jpeg' | 'image/png' | null {
  if (head.subarray(0, 5).toString('latin1') === '%PDF-')
    return 'application/pdf';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
    return 'image/jpeg';
  if (
    head
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  return null;
}
