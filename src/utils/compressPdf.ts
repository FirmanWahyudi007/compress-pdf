import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
// Import encode (default) and init (named) from encode module directly
import mozjpegEncode, { init as initMozjpegEncoder } from '@jsquash/jpeg/encode';
// Import WASM file as URL to ensure correct path in Vite
import mozjpegEncWasmUrl from '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm?url';

// Configure PDF.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

// Flag to track mozjpeg initialization status
let mozjpegInitialized = false;
let mozjpegInitPromise: Promise<void> | null = null;

/**
 * Initialize mozjpeg WASM encoder
 * Must be called before using mozjpegEncode
 */
async function ensureMozjpegInitialized(): Promise<boolean> {
  if (mozjpegInitialized) return true;
  
  if (mozjpegInitPromise) {
    await mozjpegInitPromise;
    return mozjpegInitialized;
  }
  
  mozjpegInitPromise = (async () => {
    try {
      console.log('[PDF] Initializing mozjpeg WASM encoder...');
      console.log('[PDF] WASM URL:', mozjpegEncWasmUrl);
      
      // Fetch the WASM file manually to ensure correct MIME type handling
      const wasmResponse = await fetch(mozjpegEncWasmUrl);
      if (!wasmResponse.ok) {
        throw new Error(`Failed to fetch WASM: ${wasmResponse.status}`);
      }
      
      const wasmBuffer = await wasmResponse.arrayBuffer();
      const wasmModule = await WebAssembly.compile(wasmBuffer);
      
      // Initialize with the compiled module
      await initMozjpegEncoder(wasmModule);
      
      mozjpegInitialized = true;
      console.log('[PDF] mozjpeg WASM encoder initialized successfully');
    } catch (error) {
      console.error('[PDF] Failed to initialize mozjpeg:', error);
      mozjpegInitialized = false;
    }
  })();
  
  await mozjpegInitPromise;
  return mozjpegInitialized;
}

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

export interface CompressionOptions {
  quality?: number; // 0.0 to 1.0, default: 0.6
  scale?: number; // default: 1.0
}

export interface SelectiveImageCompressionOptions {
  quality?: number; // 0.0 to 1.0, default: 0.7
  maxWidth?: number; // default: 2800
  maxHeight?: number; // default: 2800
  dpi?: number; // DPI for rendering, default: 200
  aggressiveCompression?: boolean; // If true, compress all pages with images regardless of text
}

export interface ApiCompressionOptions {
  endpoint?: string;
  method?: 'images-in-place' | 'image-based' | 'structure-only' | 'advanced';
  quality?: number;
  maxWidth?: number;
  maxHeight?: number;
  params?: Record<string, any>;
}

export interface CompressionStats {
  originalSize: number;
  finalSize: number;
  reduction: number;
  pagesPreserved: number;
  pagesCompressed: number;
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

export function calculateReduction(original: number, compressed: number): number {
  if (original === 0) return 0;
  return Math.round(((original - compressed) / original) * 100);
}

/**
 * Safely creates a copy of ArrayBuffer to avoid detached buffer issues
 */
function safeCloneArrayBuffer(buffer: ArrayBuffer): ArrayBuffer {
  return buffer.slice(0);
}

/**
 * Cleans up canvas to free memory
 */
function cleanupCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 1;
  canvas.height = 1;
}

/**
 * Gets ImageData from canvas
 */
function getImageDataFromCanvas(canvas: HTMLCanvasElement): ImageData {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not get canvas context');
  }
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Converts canvas to JPEG using mozjpeg WASM encoder
 * mozjpeg produces significantly smaller files than browser's native encoder
 * at the same visual quality level
 */
async function canvasToJpegWithMozjpeg(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<Uint8Array> {
  // Ensure mozjpeg is initialized first
  const initialized = await ensureMozjpegInitialized();
  if (!initialized) {
    throw new Error('mozjpeg WASM not initialized');
  }
  
  try {
    const imageData = getImageDataFromCanvas(canvas);
    
    // mozjpeg quality is 1-100, our quality is 0-1
    const mozjpegQuality = Math.round(quality * 100);
    
    const jpegBuffer = await mozjpegEncode(imageData, {
      quality: mozjpegQuality,
    });
    
    return new Uint8Array(jpegBuffer);
  } catch (error) {
    console.warn('[PDF] mozjpeg encoding failed, falling back to native encoder:', error);
    // Fallback to native encoder if mozjpeg fails
    const blob = await canvasToJpegBlobNative(canvas, quality);
    return new Uint8Array(await blob.arrayBuffer());
  }
}

/**
 * Native browser JPEG encoder (fallback)
 */
async function canvasToJpegBlobNative(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Failed to create JPEG blob'));
        }
      },
      'image/jpeg',
      quality
    );
  });
}

/**
 * Converts canvas to JPEG with specified quality
 * Uses mozjpeg for better compression when available
 */
async function canvasToJpegBlob(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<Blob> {
  // Try mozjpeg first for better compression
  try {
    const jpegBytes = await canvasToJpegWithMozjpeg(canvas, quality);
    // Convert to ArrayBuffer to avoid SharedArrayBuffer type issues
    const buffer = new ArrayBuffer(jpegBytes.length);
    new Uint8Array(buffer).set(jpegBytes);
    return new Blob([buffer], { type: 'image/jpeg' });
  } catch {
    // Fallback to native encoder
    return canvasToJpegBlobNative(canvas, quality);
  }
}

/**
 * Analyzes page content to determine compression strategy
 */
async function analyzePageContent(page: pdfjsLib.PDFPageProxy): Promise<{
  hasSignificantText: boolean;
  imageCount: number;
  textLength: number;
  isTextHeavy: boolean;
  isImageHeavy: boolean;
  shouldCompress: boolean;
  compressionStrategy: 'preserve' | 'compress-low' | 'compress-high';
}> {
  // Get text content
  const textContent = await page.getTextContent();
  const textLength = textContent.items.reduce((acc, item) => {
    return 'str' in item ? acc + item.str.length : acc;
  }, 0);
  const hasSignificantText = textLength > 50;

  // Count images using operator list (expanded detection)
  const ops = await page.getOperatorList();

  // Include additional image operators that some PDFs use
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjsOps = pdfjsLib.OPS as any;
  const extraOps = [
    pdfjsOps.paintJpegXObject,
    pdfjsOps.paintImageXObjectRepeat,
    pdfjsOps.paintInlineImageXObjectRepeat,
  ].filter((v): v is number => typeof v === 'number');

  const imageOps = new Set<number>([
    pdfjsLib.OPS.paintImageXObject,
    pdfjsLib.OPS.paintInlineImageXObject,
    pdfjsLib.OPS.paintImageMaskXObject,
    ...extraOps,
  ]);

  let imageCount = 0;
  for (const op of ops.fnArray) {
    if (imageOps.has(op)) {
      imageCount++;
    }
  }

  // Determine content type and strategy
  const hasImages = imageCount > 0;
  const isTextHeavy = textLength > 500 && imageCount === 0; // Pure text page
  const isImageHeavy = imageCount >= 2 || (imageCount > 0 && textLength < 200);
  
  // Compression strategy:
  // - Pure text (no images, lots of text) -> preserve
  // - Has images but lots of text -> compress with high quality
  // - Image-heavy or scanned -> compress with normal quality
  let compressionStrategy: 'preserve' | 'compress-low' | 'compress-high';
  let shouldCompress: boolean;
  
  if (isTextHeavy) {
    // Pure text page - preserve
    compressionStrategy = 'preserve';
    shouldCompress = false;
  } else if (hasImages && hasSignificantText) {
    // Mixed content - compress with high quality to preserve text readability
    compressionStrategy = 'compress-high';
    shouldCompress = true;
  } else if (hasImages) {
    // Image-heavy or scanned - compress with normal quality
    compressionStrategy = 'compress-low';
    shouldCompress = true;
  } else {
    // No images, little text - preserve (edge case)
    compressionStrategy = 'preserve';
    shouldCompress = false;
  }

  return {
    hasSignificantText,
    imageCount,
    textLength,
    isTextHeavy,
    isImageHeavy,
    shouldCompress,
    compressionStrategy,
  };
}

/**
 * Renders PDF page to canvas with optimal settings
 */
async function renderPageToCanvas(
  page: pdfjsLib.PDFPageProxy,
  scale: number
): Promise<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', {
    alpha: false, // Disable alpha for better performance
    willReadFrequently: false,
  });

  if (!ctx) {
    throw new Error('Could not get canvas context');
  }

  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);

  // White background for better compression
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Enable image smoothing for better quality
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  await page.render({
    canvasContext: ctx,
    viewport,
    canvas,
  }).promise;

  return canvas;
}

/**
 * Optimizes JPEG quality based on compression strategy and content
 * IMPORTANT: Respects user's baseQuality setting, does NOT force higher values
 */
function optimizeQualityForContent(
  baseQuality: number,
  strategy: 'preserve' | 'compress-low' | 'compress-high',
  canvasWidth: number,
  canvasHeight: number
): number {
  // Clamp base quality to valid range
  let quality = Math.min(0.95, Math.max(0.20, baseQuality));

  // Strategy adjustment - respect user's quality setting
  if (strategy === 'compress-high') {
    // Mixed content (text + images): slightly higher than base, but capped
    // This helps preserve text readability without blowing up file size
    quality = Math.min(0.85, quality + 0.10);
  } else if (strategy === 'compress-low') {
    // Image-heavy/scanned: more aggressive compression
    quality = Math.max(0.20, quality - 0.05);
  }

  // Resolution adjustment - ONLY decrease quality for large images, never increase
  const megapixels = (canvasWidth * canvasHeight) / (1024 * 1024);

  if (megapixels > 6) {
    // Very high resolution - can afford lower quality
    quality = Math.max(0.20, quality - 0.15);
  } else if (megapixels > 4) {
    // High resolution
    quality = Math.max(0.20, quality - 0.10);
  } else if (megapixels > 2) {
    // Medium-high resolution
    quality = Math.max(0.20, quality - 0.05);
  }
  // For small images (<2MP), keep quality as-is to avoid artifacts

  return quality;
}

/**
 * Clears PDF metadata to reduce file size
 */
function clearPdfMetadata(pdfDoc: PDFDocument): void {
  pdfDoc.setProducer('');
  pdfDoc.setCreator('');
  pdfDoc.setTitle('');
  pdfDoc.setAuthor('');
  pdfDoc.setSubject('');
  pdfDoc.setKeywords([]);
  pdfDoc.setCreationDate(new Date());
  pdfDoc.setModificationDate(new Date());
}

// ============================================================================
// COMPRESSION METHODS
// ============================================================================

/**
 * Compresses PDF by converting all pages to JPEG images
 * Best for: Scanned documents, image-heavy PDFs
 * Trade-off: Loses text selectability but achieves maximum compression
 */
export async function compressPdfToImages(
  input: ArrayBuffer,
  options: CompressionOptions = {}
): Promise<Uint8Array> {
  const { quality = 0.6, scale = 1.5 } = options;
  const inputCopy = safeCloneArrayBuffer(input);

  try {
    const loadingTask = pdfjsLib.getDocument({ data: inputCopy });
    const pdfDocument = await loadingTask.promise;
    const newPdfDoc = await PDFDocument.create();

    for (let pageNum = 1; pageNum <= pdfDocument.numPages; pageNum++) {
      const page = await pdfDocument.getPage(pageNum);
      const canvas = await renderPageToCanvas(page, scale);
      const jpegBlob = await canvasToJpegBlob(canvas, quality);
      const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());

      const viewport = page.getViewport({ scale: 1.0 });
      const pdfPage = newPdfDoc.addPage([viewport.width, viewport.height]);
      const image = await newPdfDoc.embedJpg(jpegBytes);
      
      pdfPage.drawImage(image, {
        x: 0,
        y: 0,
        width: viewport.width,
        height: viewport.height,
      });

      cleanupCanvas(canvas);
    }

    clearPdfMetadata(newPdfDoc);
    return await newPdfDoc.save({ useObjectStreams: true });

  } catch (error) {
    console.error('Error compressing PDF:', error);
    throw new Error(
      `PDF compression failed: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Optimizes PDF structure without converting to images
 * Best for: Text-heavy documents where selectability is important
 * Trade-off: Minimal compression but preserves all content
 */
export async function compressPdfWithPdfLibOnly(
  input: ArrayBuffer
): Promise<Uint8Array> {
  try {
    const inputCopy = safeCloneArrayBuffer(input);
    const pdfDoc = await PDFDocument.load(inputCopy, {
      updateMetadata: false,
    });

    clearPdfMetadata(pdfDoc);

    return await pdfDoc.save({
      useObjectStreams: true,
      objectsPerTick: 100,
    });

  } catch (error) {
    console.error('Error optimizing PDF:', error);
    throw new Error(
      `PDF optimization failed: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Smart compression: Preserves text pages, compresses image pages
 * Best for: Mixed content documents
 * Trade-off: Balanced approach between quality and compression
 * 
 * IMPROVED: Better image rendering and quality optimization
 */
export async function compressPdfImagesInPlace(
  input: ArrayBuffer,
  options: SelectiveImageCompressionOptions = {}
): Promise<Uint8Array> {
  const {
    quality = 0.7,
    maxWidth = 2800,
    maxHeight = 2800,
    dpi = 200,
    aggressiveCompression = false,
  } = options;

  const originalSize = input.byteLength;
  const inputForPdfJs = safeCloneArrayBuffer(input);
  const inputForPdfLib = safeCloneArrayBuffer(input);
  const inputForFallback = safeCloneArrayBuffer(input);

  try {
    console.log('[PDF] Starting smart compression...');
    console.log(`[PDF] Settings: Quality=${quality}, MaxSize=${maxWidth}x${maxHeight}, DPI=${dpi}, Aggressive=${aggressiveCompression}`);

    const loadingTask = pdfjsLib.getDocument({ data: inputForPdfJs });
    const pdfDocument = await loadingTask.promise;
    const originalPdf = await PDFDocument.load(inputForPdfLib, {
      updateMetadata: false,
    });
    const newPdf = await PDFDocument.create();

    let pagesPreserved = 0;
    let pagesCompressed = 0;

    for (let pageNum = 1; pageNum <= pdfDocument.numPages; pageNum++) {
      const page = await pdfDocument.getPage(pageNum);
      const analysis = await analyzePageContent(page);

      console.log(
        `[PDF] Page ${pageNum}: Text=${analysis.textLength} chars, Images=${analysis.imageCount}, ` +
        `Strategy=${analysis.compressionStrategy.toUpperCase()}`
      );

      // Only preserve pure text pages (no images at all), unless aggressive mode
      if (analysis.compressionStrategy === 'preserve' && !aggressiveCompression) {
        try {
          const [copiedPage] = await newPdf.copyPages(originalPdf, [pageNum - 1]);
          newPdf.addPage(copiedPage);
          pagesPreserved++;
          console.log(`[PDF] Preserved page ${pageNum} (pure text)`);
          continue;
        } catch {
          console.log(`[PDF] Failed to copy page ${pageNum}, will compress instead`);
        }
      }

      // Compress all pages with images
      const originalViewport = page.getViewport({ scale: 1.0 });
      
      // Calculate render scale directly from DPI (72 is PDF standard)
      // This ensures DPI slider actually controls the output resolution
      const dpiScale = dpi / 72;
      
      // Apply max dimension constraints
      const widthScale = maxWidth / originalViewport.width;
      const heightScale = maxHeight / originalViewport.height;
      
      // Use the smallest scale to fit within all constraints
      const renderScale = Math.min(dpiScale, widthScale, heightScale);
      
      // Final pixel dimensions
      const targetWidth = Math.floor(originalViewport.width * renderScale);
      const targetHeight = Math.floor(originalViewport.height * renderScale);
      
      console.log(`[PDF] DPI=${dpi} → scale=${renderScale.toFixed(2)}x → ${targetWidth}x${targetHeight}px`);

      // Render directly at target scale (no 2x oversample - DPI controls quality)
      const canvas = await renderPageToCanvas(page, renderScale);
      
      const optimalQuality = optimizeQualityForContent(
        quality,
        analysis.compressionStrategy,
        canvas.width,
        canvas.height
      );

      console.log(`[PDF] Using quality ${(optimalQuality * 100).toFixed(0)}% (${analysis.compressionStrategy})`);

      const jpegBlob = await canvasToJpegBlob(canvas, optimalQuality);
      const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
      
      console.log(`[PDF] JPEG size: ${formatBytes(jpegBytes.length)}`);
      
      // NOTE: Removed per-page size guard because estimated page size was inaccurate
      // Total PDF size comparison at the end is more reliable
      
      const embeddedImage = await newPdf.embedJpg(jpegBytes);

      const newPage = newPdf.addPage([
        originalViewport.width,
        originalViewport.height,
      ]);
      
      newPage.drawImage(embeddedImage, {
        x: 0,
        y: 0,
        width: originalViewport.width,
        height: originalViewport.height,
      });

      pagesCompressed++;
      cleanupCanvas(canvas);
      console.log(`[PDF] Compressed page ${pageNum}`);
    }

    clearPdfMetadata(newPdf);
    const result = await newPdf.save({
      useObjectStreams: true,
      objectsPerTick: 100,
    });

    const finalSize = result.length;
    const reduction = calculateReduction(originalSize, finalSize);

    console.log('\n[PDF] === Compression Summary ===');
    console.log(`[PDF] Total pages: ${pdfDocument.numPages}`);
    console.log(`[PDF] Pages preserved: ${pagesPreserved}`);
    console.log(`[PDF] Pages compressed: ${pagesCompressed}`);
    console.log(`[PDF] Original size: ${formatBytes(originalSize)}`);
    console.log(`[PDF] Final size: ${formatBytes(finalSize)}`);
    console.log(`[PDF] Reduction: ${reduction}%`);
    console.log('[PDF] =============================');

    // Fallback conditions:
    // 1. No pages were compressed at all (all text-only)
    // 2. Compression made file significantly bigger (>5% tolerance)
    const isMuchBigger = finalSize > originalSize * 1.05;
    
    if (pagesCompressed === 0) {
      console.log('[PDF] No pages were compressed (all text-only). Using structure optimization...');
      const fallbackResult = await compressPdfWithPdfLibOnly(inputForFallback);
      const fallbackReduction = calculateReduction(originalSize, fallbackResult.length);
      console.log(`[PDF] Fallback result: ${formatBytes(fallbackResult.length)} (${fallbackReduction}% reduction)`);
      return fallbackResult;
    }
    
    if (isMuchBigger) {
      console.log(`[PDF] Compression increased size by more than 5% (${formatBytes(finalSize)} vs ${formatBytes(originalSize)}). Using structure optimization...`);
      const fallbackResult = await compressPdfWithPdfLibOnly(inputForFallback);
      const fallbackReduction = calculateReduction(originalSize, fallbackResult.length);
      console.log(`[PDF] Fallback result: ${formatBytes(fallbackResult.length)} (${fallbackReduction}% reduction)`);
      return fallbackResult;
    }

    // Return compressed result even if slightly bigger (within 5% tolerance)
    if (finalSize > originalSize) {
      console.log(`[PDF] Note: Result is slightly larger but within tolerance. Returning compressed version.`);
    }

    return result;

  } catch (error) {
    console.error('[PDF] Error in compression:', error);
    console.log('[PDF] Falling back to structure optimization...');
    const fallbackResult = await compressPdfWithPdfLibOnly(inputForFallback);
    return fallbackResult;
  }
}

// ============================================================================
// API COMPRESSION METHODS
// ============================================================================

/**
 * Sends PDF to backend API for compression
 */
export async function compressPdfViaApi(
  input: ArrayBuffer | File,
  options: ApiCompressionOptions = {}
): Promise<Uint8Array> {
  const {
    endpoint = '/api/compress-pdf',
    method = 'images-in-place',
    quality = 0.7,
    maxWidth,
    maxHeight,
    params = {},
  } = options;

  try {
    console.log('[PDF] Sending PDF to API for compression...');

    const formData = new FormData();
    const blob = input instanceof ArrayBuffer 
      ? new Blob([input], { type: 'application/pdf' })
      : input;
    
    formData.append('pdf', blob, 'document.pdf');

    const apiParams = {
      method,
      quality: quality.toString(),
      ...(maxWidth && { maxWidth: maxWidth.toString() }),
      ...(maxHeight && { maxHeight: maxHeight.toString() }),
      ...params,
    };

    Object.entries(apiParams).forEach(([key, value]) => {
      formData.append(key, value);
    });

    const response = await fetch(endpoint, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `API request failed: ${response.status} ${response.statusText} - ${errorText}`
      );
    }

    const compressedBlob = await response.blob();
    const compressedBytes = new Uint8Array(await compressedBlob.arrayBuffer());

    console.log(`[PDF] API compression successful: ${formatBytes(compressedBytes.length)}`);
    return compressedBytes;

  } catch (error) {
    console.error('[PDF] Error in API compression:', error);
    throw new Error(
      `API compression failed: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Uploads PDF for async compression
 */
export async function uploadPdfForCompression(
  input: ArrayBuffer | File,
  options: ApiCompressionOptions = {}
): Promise<string> {
  const {
    endpoint = '/api/compress-pdf-async',
    method = 'images-in-place',
    quality = 0.7,
    maxWidth,
    maxHeight,
    params = {},
  } = options;

  try {
    const formData = new FormData();
    const blob = input instanceof ArrayBuffer
      ? new Blob([input], { type: 'application/pdf' })
      : input;
    
    formData.append('pdf', blob, 'document.pdf');

    const apiParams = {
      method,
      quality: quality.toString(),
      ...(maxWidth && { maxWidth: maxWidth.toString() }),
      ...(maxHeight && { maxHeight: maxHeight.toString() }),
      ...params,
    };

    Object.entries(apiParams).forEach(([key, value]) => {
      formData.append(key, value);
    });

    const response = await fetch(endpoint, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      throw new Error(`Upload failed: ${response.status} ${response.statusText}`);
    }

    const result = await response.json();
    const jobId = result.jobId || result.id;

    if (!jobId) {
      throw new Error('No job ID returned from API');
    }

    console.log(`[PDF] Upload successful. Job ID: ${jobId}`);
    return jobId;

  } catch (error) {
    console.error('[PDF] Error uploading PDF:', error);
    throw new Error(
      `Upload failed: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Checks compression job status
 */
export async function checkCompressionStatus(
  jobId: string,
  statusEndpoint = '/api/compress-status'
): Promise<{
  status: 'pending' | 'processing' | 'completed' | 'failed';
  progress?: number;
  resultUrl?: string;
  error?: string;
  estimatedTime?: number;
}> {
  try {
    const response = await fetch(`${statusEndpoint}?jobId=${jobId}`);

    if (!response.ok) {
      throw new Error(`Status check failed: ${response.status} ${response.statusText}`);
    }

    return await response.json();

  } catch (error) {
    console.error('[PDF] Error checking status:', error);
    throw new Error(
      `Status check failed: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

// ============================================================================
// RE-EXPORT HYBRID IMAGE-ONLY COMPRESSION
// ============================================================================

export { 
  compressHybridImageOnly,
  DEFAULT_HYBRID_SETTINGS,
} from './hybridImageOnly';
export type { 
  HybridCompressionSettings, 
  HybridCompressionResult 
} from './hybridImageOnly';