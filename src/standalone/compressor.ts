/**
 * Standalone PDF Image Compressor
 * 
 * All-in-one module for compressing PDF images. No QPDF dependency.
 * 
 * Process:
 * 1. Extract images from PDF using pdf.js
 * 2. Downscale large images (if needed)
 * 3. Re-encode as JPEG using mozjpeg (high quality, small size)
 * 4. Replace images in PDF using pdf-lib
 */

import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, PDFName, PDFDict } from 'pdf-lib';
import mozjpegEncode, { init as initMozjpegEncoder } from '@jsquash/jpeg/encode';
import mozjpegEncWasmUrl from '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm?url';
import { safeCopy, assertValidPdf, formatBytes, withTimeout, yieldToEventLoop } from './utils';

// ============================================================================
// PDF.JS CONFIGURATION
// ============================================================================

// Configure PDF.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

// ============================================================================
// CONSTANTS
// ============================================================================

/** Timeout for getPage() call in ms */
const PAGE_LOAD_TIMEOUT = 30_000;

/** Timeout for getOperatorList() call in ms */
const OPERATOR_LIST_TIMEOUT = 60_000;

/** Timeout for getting image object in ms */
const IMAGE_OBJECT_TIMEOUT = 15_000;

/** Timeout for retry on known problematic objects */
const RETRY_TIMEOUT = 3_000;

/** Yield to event loop every N pages */
const YIELD_EVERY_N_PAGES = 10;

/** Cleanup PDF document memory every N pages */
const CLEANUP_EVERY_N_PAGES = 50;

/** Path to standard fonts (copy pdfjs-dist/standard_fonts to public folder) */
const STANDARD_FONT_DATA_URL = '/standard_fonts/';

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

export type CompressionPreset = 'low' | 'balanced' | 'high' | 'maximum';

export interface CompressionSettings {
  /** JPEG quality 0-100 */
  jpegQuality: number;
  /** Maximum width for images (larger will be downscaled) */
  maxWidth: number;
  /** Maximum height for images (larger will be downscaled) */
  maxHeight: number;
  /** Minimum image dimension to process (skip tiny images) */
  minImageSize: number;
}

export interface CompressionStats {
  totalImages: number;
  imagesCompressed: number;
  imagesSkipped: number;
  imagesFailed: number;
  originalImageSize: number;
  compressedImageSize: number;
}

export interface CompressionResult {
  /** Compressed PDF bytes */
  bytes: Uint8Array;
  /** Compressed PDF as Blob (for download) */
  blob: Blob;
  /** Original PDF size */
  originalSize: number;
  /** Final size after compression */
  finalSize: number;
  /** Reduction percentage */
  reduction: number;
  /** Compression statistics */
  stats: CompressionStats;
  /** Any warnings during compression */
  warnings: string[];
}

export type ProgressCallback = (stage: string, progress: number, message: string) => void;

// ============================================================================
// PRESETS
// ============================================================================

/**
 * Compression presets from minimal to maximum compression
 */
export const PRESETS: Record<CompressionPreset, CompressionSettings> = {
  /** Minimal compression - highest quality, largest file */
  low: {
    jpegQuality: 90,
    maxWidth: 2560,
    maxHeight: 2560,
    minImageSize: 100,
  },
  /** Balanced compression - good quality and size */
  balanced: {
    jpegQuality: 75,
    maxWidth: 1920,
    maxHeight: 1920,
    minImageSize: 100,
  },
  /** High compression - smaller file, slightly reduced quality */
  high: {
    jpegQuality: 60,
    maxWidth: 1440,
    maxHeight: 1440,
    minImageSize: 80,
  },
  /** Maximum compression - smallest file, noticeable quality reduction */
  maximum: {
    jpegQuality: 45,
    maxWidth: 1280,
    maxHeight: 1280,
    minImageSize: 50,
  },
};

// ============================================================================
// MOZJPEG INITIALIZATION
// ============================================================================

let mozjpegInitialized = false;
let mozjpegInitPromise: Promise<void> | null = null;

async function ensureMozjpegInitialized(): Promise<boolean> {
  if (mozjpegInitialized) return true;
  
  if (mozjpegInitPromise) {
    await mozjpegInitPromise;
    return mozjpegInitialized;
  }
  
  mozjpegInitPromise = (async () => {
    try {
      console.log('[Compressor] Initializing mozjpeg...');
      const wasmResponse = await fetch(mozjpegEncWasmUrl);
      if (!wasmResponse.ok) {
        throw new Error(`Failed to fetch WASM: ${wasmResponse.status}`);
      }
      
      const wasmBuffer = await wasmResponse.arrayBuffer();
      const wasmModule = await WebAssembly.compile(wasmBuffer);
      await initMozjpegEncoder(wasmModule);
      
      mozjpegInitialized = true;
      console.log('[Compressor] mozjpeg initialized successfully');
    } catch (error) {
      console.error('[Compressor] Failed to initialize mozjpeg:', error);
      mozjpegInitialized = false;
    }
  })();
  
  await mozjpegInitPromise;
  return mozjpegInitialized;
}

// ============================================================================
// IMAGE EXTRACTION (from PDF.js)
// ============================================================================

interface ExtractedImage {
  id: string;
  pageNum: number;
  imageIndex: number;
  objName: string;
  imageData: ImageData;
  width: number;
  height: number;
  originalSize?: number;
}

/**
 * Get PDF.js object with callback-based approach
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
function getPdfJsObject(
  page: any, 
  objId: string, 
  timeoutMs: number,
  failedCache?: Set<string>
): Promise<any> {
/* eslint-enable @typescript-eslint/no-explicit-any */
  if (failedCache?.has(objId)) {
    return Promise.reject(new Error(`Skipped (previously failed): ${objId}`));
  }
  
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      failedCache?.add(objId);
      reject(new Error(`Timeout ${timeoutMs}ms: getImageObject(${objId})`));
    }, timeoutMs);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const done = (data: any) => {
      clearTimeout(timer);
      if (data) {
        resolve(data);
      } else {
        failedCache?.add(objId);
        reject(new Error(`Object resolved to null: ${objId}`));
      }
    };

    try {
      if (page.objs && typeof page.objs.get === 'function') {
        page.objs.get(objId, done);
        return;
      }
    } catch (e) {
      console.warn(`[Extractor] page.objs.get failed for ${objId}:`, e);
    }

    try {
      if (page.commonObjs && typeof page.commonObjs.get === 'function') {
        page.commonObjs.get(objId, done);
        return;
      }
    } catch (e) {
      console.warn(`[Extractor] page.commonObjs.get failed for ${objId}:`, e);
    }

    clearTimeout(timer);
    failedCache?.add(objId);
    reject(new Error(`Could not get PDF object: ${objId}`));
  });
}

/**
 * Get color space name from pdf.js color space object
 */
function getColorSpaceName(colorSpace: unknown): string {
  if (!colorSpace) return 'Unknown';
  
  if (typeof colorSpace === 'string') return colorSpace;
  
  if (typeof colorSpace === 'object' && colorSpace !== null) {
    const cs = colorSpace as { name?: string; numComps?: number };
    if (cs.name) return cs.name;
    if (cs.numComps === 1) return 'DeviceGray';
    if (cs.numComps === 3) return 'DeviceRGB';
    if (cs.numComps === 4) return 'DeviceCMYK';
  }
  
  return 'Unknown';
}

/**
 * Convert raw bytes to ImageData
 */
function rawBytesToImageData(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  colorSpace: string,
  hasAlpha: boolean
): ImageData {
  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);

  if (colorSpace === 'DeviceGray' || colorSpace === 'Gray') {
    for (let i = 0; i < pixelCount; i++) {
      const gray = data[i] || 0;
      rgba[i * 4] = gray;
      rgba[i * 4 + 1] = gray;
      rgba[i * 4 + 2] = gray;
      rgba[i * 4 + 3] = 255;
    }
  } else if (colorSpace === 'DeviceRGB' || colorSpace === 'RGB') {
    for (let i = 0; i < pixelCount; i++) {
      rgba[i * 4] = data[i * 3] || 0;
      rgba[i * 4 + 1] = data[i * 3 + 1] || 0;
      rgba[i * 4 + 2] = data[i * 3 + 2] || 0;
      rgba[i * 4 + 3] = 255;
    }
  } else if (colorSpace === 'DeviceCMYK' || colorSpace === 'CMYK') {
    for (let i = 0; i < pixelCount; i++) {
      const c = (data[i * 4] || 0) / 255;
      const m = (data[i * 4 + 1] || 0) / 255;
      const y = (data[i * 4 + 2] || 0) / 255;
      const k = (data[i * 4 + 3] || 0) / 255;
      
      rgba[i * 4] = Math.round(255 * (1 - c) * (1 - k));
      rgba[i * 4 + 1] = Math.round(255 * (1 - m) * (1 - k));
      rgba[i * 4 + 2] = Math.round(255 * (1 - y) * (1 - k));
      rgba[i * 4 + 3] = 255;
    }
  } else if (hasAlpha && data.length === pixelCount * 4) {
    rgba.set(data);
  } else {
    for (let i = 0; i < pixelCount; i++) {
      rgba[i * 4] = data[i * 3] || 0;
      rgba[i * 4 + 1] = data[i * 3 + 1] || 0;
      rgba[i * 4 + 2] = data[i * 3 + 2] || 0;
      rgba[i * 4 + 3] = 255;
    }
  }

  return new ImageData(rgba, width, height);
}

/**
 * Extract all images from PDF
 */
async function extractImagesFromPdf(
  pdfData: Uint8Array,
  minSize: number,
  onProgress?: (page: number, total: number) => void
): Promise<{ images: ExtractedImage[]; totalPages: number; warnings: string[] }> {
  const images: ExtractedImage[] = [];
  const warnings: string[] = [];
  const failedObjectCache = new Set<string>();

  let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

  try {
    const pdfDataCopy = safeCopy(pdfData);
    
    loadingTask = pdfjsLib.getDocument({ 
      data: pdfDataCopy,
      standardFontDataUrl: STANDARD_FONT_DATA_URL,
      stopAtErrors: true,
      disableFontFace: true,
    });
    
    const pdfDoc = await loadingTask.promise;
    const totalPages = pdfDoc.numPages;

    console.log(`[Extractor] PDF loaded: ${totalPages} pages`);

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      onProgress?.(pageNum, totalPages);
      
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let page: any = null;
      
      try {
        page = await withTimeout(
          pdfDoc.getPage(pageNum), 
          PAGE_LOAD_TIMEOUT, 
          `getPage(${pageNum})`
        );
        
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ops: any = await withTimeout(
          page.getOperatorList(), 
          OPERATOR_LIST_TIMEOUT, 
          `getOperatorList(${pageNum})`
        );
        
        let imageIndex = 0;

        for (let i = 0; i < ops.fnArray.length; i++) {
          const fn = ops.fnArray[i];
          
          const isImageOp = 
            fn === pdfjsLib.OPS.paintImageXObject ||
            fn === pdfjsLib.OPS.paintInlineImageXObject ||
            fn === pdfjsLib.OPS.paintImageMaskXObject;

          if (!isImageOp) continue;

          const args = ops.argsArray[i];
          if (!args || args.length === 0) continue;

          try {
            const objName = typeof args[0] === 'string' ? args[0] : `inline_${imageIndex}`;
            
            if (typeof args[0] === 'string' && failedObjectCache.has(args[0])) {
              imageIndex++;
              continue;
            }
            
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let imgObj: any = null;
            
            if (args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) {
              imgObj = args[0];
            } else if (typeof args[0] === 'string') {
              const isLikelyShared = args[0].includes('g_') || args[0].includes('_p');
              const timeout = isLikelyShared ? RETRY_TIMEOUT : IMAGE_OBJECT_TIMEOUT;
              
              try {
                imgObj = await getPdfJsObject(page, args[0], timeout, failedObjectCache);
              } catch (getObjError) {
                const errMsg = getObjError instanceof Error ? getObjError.message : 'Unknown error';
                if (!errMsg.includes('previously failed')) {
                  warnings.push(`Page ${pageNum}: Skipped image "${objName}" - ${errMsg}`);
                }
                imageIndex++;
                continue;
              }
            }

            if (!imgObj) {
              imageIndex++;
              continue;
            }

            const width = imgObj.width || imgObj.naturalWidth || 0;
            const height = imgObj.height || imgObj.naturalHeight || 0;

            if (width < minSize || height < minSize || width * height < minSize * minSize) {
              continue;
            }

            let imageData: ImageData;
            const colorSpaceName = getColorSpaceName(imgObj.colorSpace);
            const hasAlpha = imgObj.kind === 2;

            if (imgObj.data) {
              imageData = rawBytesToImageData(
                imgObj.data,
                width,
                height,
                colorSpaceName,
                hasAlpha
              );
            } else if (imgObj.bitmap) {
              const canvas = new OffscreenCanvas(width, height);
              const ctx = canvas.getContext('2d');
              if (!ctx) throw new Error('Could not get canvas context');
              
              ctx.drawImage(imgObj.bitmap, 0, 0);
              imageData = ctx.getImageData(0, 0, width, height);
            } else {
              imageIndex++;
              continue;
            }

            images.push({
              id: `page${pageNum}_img${imageIndex}`,
              pageNum,
              imageIndex,
              objName,
              imageData,
              width,
              height,
              originalSize: imgObj.data?.length,
            });

            imageIndex++;

          } catch (imgError) {
            const msg = imgError instanceof Error ? imgError.message : 'Unknown error';
            warnings.push(`Page ${pageNum}: Error extracting image ${imageIndex}: ${msg}`);
            imageIndex++;
          }
        }

      } catch (pageError) {
        const msg = pageError instanceof Error ? pageError.message : 'Unknown error';
        warnings.push(`Page ${pageNum}: Skipped - ${msg}`);
      } finally {
        try { 
          page?.cleanup?.(); 
        } catch {
          // Ignore cleanup errors
        }
      }
      
      if (pageNum % CLEANUP_EVERY_N_PAGES === 0) {
        try { 
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (pdfDoc as any).cleanup?.(); 
        } catch {
          // Ignore cleanup errors
        }
      }
      
      if (pageNum % YIELD_EVERY_N_PAGES === 0) {
        await yieldToEventLoop();
      }
    }

    await loadingTask?.destroy();

    return { images, totalPages, warnings };

  } catch (error) {
    try {
      await loadingTask?.destroy();
    } catch {
      // Ignore destroy errors
    }
    
    throw new Error(
      `PDF image extraction failed: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

// ============================================================================
// IMAGE PROCESSING
// ============================================================================

/**
 * Downscale an image if it exceeds max dimensions
 */
function downscaleImage(
  imageData: ImageData,
  maxWidth: number,
  maxHeight: number
): ImageData {
  const { width, height } = imageData;
  
  if (width <= maxWidth && height <= maxHeight) {
    return imageData;
  }
  
  const scaleX = maxWidth / width;
  const scaleY = maxHeight / height;
  const scale = Math.min(scaleX, scaleY);
  
  const newWidth = Math.floor(width * scale);
  const newHeight = Math.floor(height * scale);
  
  console.log(`[Compressor] Downscaling: ${width}x${height} → ${newWidth}x${newHeight}`);
  
  const srcCanvas = new OffscreenCanvas(width, height);
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) throw new Error('Could not get source canvas context');
  srcCtx.putImageData(imageData, 0, 0);
  
  const dstCanvas = new OffscreenCanvas(newWidth, newHeight);
  const dstCtx = dstCanvas.getContext('2d');
  if (!dstCtx) throw new Error('Could not get destination canvas context');
  
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = 'high';
  dstCtx.drawImage(srcCanvas, 0, 0, newWidth, newHeight);
  
  return dstCtx.getImageData(0, 0, newWidth, newHeight);
}

/**
 * Encode ImageData to JPEG using mozjpeg
 */
async function encodeToJpeg(
  imageData: ImageData,
  quality: number
): Promise<Uint8Array> {
  const initialized = await ensureMozjpegInitialized();
  if (!initialized) {
    throw new Error('mozjpeg not initialized');
  }
  
  const jpegBuffer = await mozjpegEncode(imageData, { quality });
  return new Uint8Array(jpegBuffer);
}

/**
 * Process a single image: downscale if needed, encode to JPEG
 */
async function processImage(
  image: ExtractedImage,
  settings: CompressionSettings
): Promise<{ jpegBytes: Uint8Array; newWidth: number; newHeight: number } | null> {
  try {
    const scaled = downscaleImage(
      image.imageData,
      settings.maxWidth,
      settings.maxHeight
    );
    
    const jpegBytes = await encodeToJpeg(scaled, settings.jpegQuality);
    
    return {
      jpegBytes,
      newWidth: scaled.width,
      newHeight: scaled.height,
    };
  } catch (error) {
    console.error(`[Compressor] Failed to process image ${image.id}:`, error);
    return null;
  }
}

// ============================================================================
// PDF IMAGE REPLACEMENT
// ============================================================================

/**
 * Replace images in PDF with compressed versions
 */
async function replaceImagesInPdf(
  originalPdfBytes: Uint8Array,
  compressedImages: Array<{ 
    id: string; 
    jpegBytes: Uint8Array; 
    width: number; 
    height: number; 
    pageNum: number 
  }>
): Promise<Uint8Array> {
  console.log(`[Compressor] Replacing ${compressedImages.length} images...`);
  
  // Group images by page
  const imagesByPage = new Map<number, typeof compressedImages>();
  for (const img of compressedImages) {
    const list = imagesByPage.get(img.pageNum) || [];
    list.push(img);
    imagesByPage.set(img.pageNum, list);
  }
  
  const pdfDoc = await PDFDocument.load(safeCopy(originalPdfBytes), {
    updateMetadata: false,
  });
  
  const pages = pdfDoc.getPages();
  let replacedCount = 0;
  
  for (const [pageNum, images] of imagesByPage) {
    const pageIdx = pageNum - 1;
    if (pageIdx < 0 || pageIdx >= pages.length) continue;
    
    const page = pages[pageIdx];
    const resources = page.node.Resources();
    if (!resources) continue;
    
    const xObjectDict = resources.get(PDFName.of('XObject'));
    if (!xObjectDict || !(xObjectDict instanceof PDFDict)) continue;
    
    const xObjectNames = Array.from(xObjectDict.keys());
    
    for (let i = 0; i < Math.min(images.length, xObjectNames.length); i++) {
      const img = images[i];
      const name = xObjectNames[i];
      
      try {
        if (!img.jpegBytes || img.jpegBytes.length === 0) {
          continue;
        }
        
        const embeddedImg = await pdfDoc.embedJpg(safeCopy(img.jpegBytes));
        
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const imgRef = (embeddedImg as any).ref;
        
        if (imgRef) {
          xObjectDict.set(name, imgRef);
          replacedCount++;
        }
      } catch (err) {
        console.warn(`[Compressor] Could not replace image ${i} on page ${pageNum}:`, err);
      }
    }
  }
  
  console.log(`[Compressor] Replaced ${replacedCount} images`);
  
  const result = await pdfDoc.save({ useObjectStreams: true });
  
  if (!result || result.length === 0) {
    throw new Error('PDFDocument.save() returned empty result');
  }
  
  return result;
}

// ============================================================================
// MAIN COMPRESSION FUNCTIONS
// ============================================================================

/**
 * Compress PDF with specific settings
 */
export async function compressPdf(
  pdfData: ArrayBuffer | Uint8Array | File,
  settings: CompressionSettings,
  onProgress?: ProgressCallback
): Promise<CompressionResult> {
  // Convert File to ArrayBuffer if needed
  let bytes: Uint8Array;
  if (pdfData instanceof File) {
    const buffer = await pdfData.arrayBuffer();
    bytes = new Uint8Array(buffer);
  } else if (pdfData instanceof ArrayBuffer) {
    bytes = new Uint8Array(pdfData);
  } else {
    bytes = pdfData;
  }
  
  const originalSize = bytes.byteLength;
  const pdfBytes = safeCopy(bytes);
  
  assertValidPdf(pdfBytes, 'input');
  
  const warnings: string[] = [];
  const stats: CompressionStats = {
    totalImages: 0,
    imagesCompressed: 0,
    imagesSkipped: 0,
    imagesFailed: 0,
    originalImageSize: 0,
    compressedImageSize: 0,
  };

  console.log('[Compressor] ====== Starting PDF Compression ======');
  console.log(`[Compressor] Original size: ${formatBytes(originalSize)}`);
  console.log('[Compressor] Settings:', settings);
  
  onProgress?.('extract', 0, 'Extracting images from PDF...');
  
  // Step 1: Extract images
  const extraction = await extractImagesFromPdf(
    pdfBytes,
    settings.minImageSize,
    (page, total) => {
      onProgress?.('extract', (page / total) * 100, `Extracting images: page ${page}/${total}`);
    }
  );
  
  stats.totalImages = extraction.images.length;
  stats.originalImageSize = extraction.images.reduce(
    (sum, img) => sum + (img.originalSize || (img.width * img.height * 4)), 
    0
  );
  warnings.push(...extraction.warnings);
  
  console.log(`[Compressor] Found ${stats.totalImages} images`);
  
  if (stats.totalImages === 0) {
    console.log('[Compressor] No images to compress');
    const resultBytes = safeCopy(pdfBytes);
    return {
      bytes: resultBytes,
      blob: new Blob([resultBytes.buffer.slice(0) as ArrayBuffer], { type: 'application/pdf' }),
      originalSize,
      finalSize: originalSize,
      reduction: 0,
      stats,
      warnings,
    };
  }
  
  // Step 2: Compress images
  onProgress?.('compress', 0, 'Compressing images...');
  
  const compressedImages: Array<{
    id: string;
    jpegBytes: Uint8Array;
    width: number;
    height: number;
    pageNum: number;
  }> = [];
  
  for (let i = 0; i < extraction.images.length; i++) {
    const image = extraction.images[i];
    const progress = ((i + 1) / extraction.images.length) * 100;
    onProgress?.('compress', progress, `Compressing image ${i + 1}/${extraction.images.length}`);
    
    const result = await processImage(image, settings);
    
    if (result) {
      compressedImages.push({
        id: image.id,
        jpegBytes: result.jpegBytes,
        width: result.newWidth,
        height: result.newHeight,
        pageNum: image.pageNum,
      });
      
      stats.imagesCompressed++;
      stats.compressedImageSize += result.jpegBytes.length;
    } else {
      stats.imagesFailed++;
      warnings.push(`Failed to compress image ${image.id}`);
    }
  }
  
  // Step 3: Replace images in PDF
  onProgress?.('replace', 0, 'Replacing images in PDF...');
  
  let finalPdf: Uint8Array;
  
  try {
    finalPdf = await replaceImagesInPdf(safeCopy(pdfBytes), compressedImages);
    assertValidPdf(finalPdf, 'after replacement');
  } catch (replaceError) {
    console.error('[Compressor] Image replacement failed:', replaceError);
    warnings.push('Image replacement failed, returning original PDF');
    finalPdf = safeCopy(pdfBytes);
  }
  
  const finalSize = finalPdf.length;
  const reduction = Math.round((1 - finalSize / originalSize) * 100);
  
  // Safety check: if result is larger, return original
  if (finalSize > originalSize * 1.02) {
    console.warn('[Compressor] Result is larger than original, returning original');
    warnings.push('Compression increased file size, returning original');
    const resultBytes = safeCopy(pdfBytes);
    return {
      bytes: resultBytes,
      blob: new Blob([resultBytes.buffer.slice(0) as ArrayBuffer], { type: 'application/pdf' }),
      originalSize,
      finalSize: originalSize,
      reduction: 0,
      stats,
      warnings,
    };
  }
  
  console.log('[Compressor] ====== Compression Summary ======');
  console.log(`[Compressor] Original: ${formatBytes(originalSize)}`);
  console.log(`[Compressor] Final: ${formatBytes(finalSize)}`);
  console.log(`[Compressor] Reduction: ${reduction}%`);
  console.log('[Compressor] ================================');
  
  onProgress?.('done', 100, 'Compression complete!');
  
  return {
    bytes: finalPdf,
    blob: new Blob([finalPdf.buffer.slice(0) as ArrayBuffer], { type: 'application/pdf' }),
    originalSize,
    finalSize,
    reduction,
    stats,
    warnings,
  };
}

/**
 * Compress PDF using a preset
 */
export async function compressPdfWithPreset(
  pdfData: ArrayBuffer | Uint8Array | File,
  preset: CompressionPreset = 'balanced',
  onProgress?: ProgressCallback
): Promise<CompressionResult> {
  const settings = PRESETS[preset];
  console.log(`[Compressor] Using preset: ${preset}`, settings);
  return compressPdf(pdfData, settings, onProgress);
}
