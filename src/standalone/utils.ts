/**
 * Utility functions for standalone PDF compressor
 */

/**
 * Format bytes to human readable string
 */
export function formatBytes(bytes: number, decimals: number = 2): string {
  if (bytes === 0) return '0 Bytes';
  
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(decimals))} ${sizes[i]}`;
}

/**
 * Download a Blob as a file
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Check if PDF header is valid
 */
export function isValidPdfHeader(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 5) return false;
  const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]);
  return signature === '%PDF-';
}

/**
 * Assert that bytes represent a valid PDF
 */
export function assertValidPdf(bytes: Uint8Array, context: string = ''): void {
  if (!bytes || bytes.length === 0) {
    throw new Error(`[${context}] PDF bytes are empty (0 bytes)`);
  }
  
  if (!isValidPdfHeader(bytes)) {
    const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]);
    throw new Error(`[${context}] No PDF header found. Got: "${signature}" (expected "%PDF-")`);
  }
}

/**
 * Safely copy Uint8Array to avoid detached buffer issues
 * Always creates a NEW ArrayBuffer - never reuses the source buffer
 */
export function safeCopy(bytes: Uint8Array): Uint8Array {
  if (!bytes || bytes.length === 0) {
    console.warn('[safeCopy] Input is empty or null');
    return new Uint8Array(0);
  }
  
  // Check if buffer is detached
  if (bytes.buffer.byteLength === 0 && bytes.length > 0) {
    console.error('[safeCopy] Input buffer is DETACHED!');
    throw new Error('Cannot copy from detached ArrayBuffer');
  }
  
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy;
}

/**
 * Promise with timeout
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout>;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(`Timeout ${ms}ms: ${label}`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
}

/**
 * Yield to event loop to prevent UI freeze
 */
export function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}
