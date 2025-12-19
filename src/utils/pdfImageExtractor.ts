/**
 * PDF Image Extractor
 * 
 * Uses pdf.js to extract embedded image XObjects from PDF files.
 * This allows us to compress images WITHOUT rasterizing entire pages,
 * preserving text selectability and vector graphics.
 * 
 * Optimized for large PDFs (1000+ pages) with:
 * - Per-page timeout to skip stuck pages
 * - Memory cleanup every N pages
 * - Event loop yielding to prevent UI freeze
 */

import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

// Configure PDF.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

// ============================================================================
// CONSTANTS
// ============================================================================

/** Timeout for getPage() call in ms */
const PAGE_LOAD_TIMEOUT = 30_000; // 30 seconds

/** Timeout for getOperatorList() call in ms */
const OPERATOR_LIST_TIMEOUT = 60_000; // 60 seconds (increased for complex pages)

/** Timeout for getting image object in ms - increased for large/complex images */
const IMAGE_OBJECT_TIMEOUT = 15_000; // 15 seconds (reduced - if it takes longer, skip it)

/** Timeout for retry on known problematic objects */
const RETRY_TIMEOUT = 3_000; // 3 seconds for retry attempts

/** Yield to event loop every N pages */
const YIELD_EVERY_N_PAGES = 10;

/** Cleanup PDF document memory every N pages */
const CLEANUP_EVERY_N_PAGES = 50;

/** Path to standard fonts (relative to public folder) */
const STANDARD_FONT_DATA_URL = '/standard_fonts/';

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

export interface ExtractedImage {
  /** Unique identifier: "page{N}_img{M}" */
  id: string;
  /** Page number (1-indexed) */
  pageNum: number;
  /** Image index within the page */
  imageIndex: number;
  /** Object name in PDF (e.g., "Im0", "img1") */
  objName: string;
  /** Raw image data as ImageData (RGBA) */
  imageData: ImageData;
  /** Original width in pixels */
  width: number;
  /** Original height in pixels */
  height: number;
  /** Bits per component (usually 8) */
  bitsPerComponent: number;
  /** Color space name */
  colorSpace: string;
  /** Whether image has alpha/mask */
  hasAlpha: boolean;
  /** Original compressed size in bytes (if available) */
  originalSize?: number;
}

export interface ExtractionResult {
  /** All extracted images */
  images: ExtractedImage[];
  /** Total pages in PDF */
  totalPages: number;
  /** Pages that had images */
  pagesWithImages: number;
  /** Any errors encountered (non-fatal) */
  warnings: string[];
}

export interface ExtractionOptions {
  /** Minimum image width to extract (skip tiny images) */
  minWidth?: number;
  /** Minimum image height to extract */
  minHeight?: number;
  /** Minimum area (width * height) to extract */
  minArea?: number;
  /** Skip images with alpha channel (harder to JPEG compress) */
  skipAlpha?: boolean;
  /** Progress callback */
  onProgress?: (current: number, total: number, message: string) => void;
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Promise with timeout - races the promise against a timeout
 * @param promise - The promise to race
 * @param ms - Timeout in milliseconds
 * @param label - Label for error message
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout>;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(`Timeout ${ms}ms: ${label}`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
}

/**
 * Yield to event loop to prevent UI freeze
 */
function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Get PDF.js object with callback-based approach and fallback to commonObjs
 * This is more reliable than direct get() which can throw if object isn't resolved yet
 * 
 * @param page - PDF.js page object
 * @param objId - Object ID to retrieve
 * @param timeoutMs - Timeout in milliseconds
 * @param failedCache - Set of object IDs that have already failed (skip immediately)
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
function getPdfJsObject(
  page: any, 
  objId: string, 
  timeoutMs: number = IMAGE_OBJECT_TIMEOUT,
  failedCache?: Set<string>
): Promise<any> {
/* eslint-enable @typescript-eslint/no-explicit-any */
  // Check if this object has already failed before - skip immediately
  if (failedCache?.has(objId)) {
    return Promise.reject(new Error(`Skipped (previously failed): ${objId}`));
  }
  
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      // Add to failed cache so we don't try again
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

    // Try page.objs first (most common)
    try {
      if (page.objs && typeof page.objs.get === 'function') {
        // Use callback-based get() - waits until object is resolved
        page.objs.get(objId, done);
        return;
      }
    } catch (e) {
      console.warn(`[ImageExtractor] page.objs.get failed for ${objId}:`, e);
    }

    // Fallback: try commonObjs (some objects like fonts/images can be here)
    try {
      if (page.commonObjs && typeof page.commonObjs.get === 'function') {
        page.commonObjs.get(objId, done);
        return;
      }
    } catch (e) {
      console.warn(`[ImageExtractor] page.commonObjs.get failed for ${objId}:`, e);
    }

    // If both fail, reject
    clearTimeout(timer);
    failedCache?.add(objId);
    reject(new Error(`Could not get PDF object: ${objId}`));
  });
}

/**
 * Converts raw image bytes to ImageData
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
    // Grayscale -> RGBA
    for (let i = 0; i < pixelCount; i++) {
      const gray = data[i] || 0;
      rgba[i * 4] = gray;
      rgba[i * 4 + 1] = gray;
      rgba[i * 4 + 2] = gray;
      rgba[i * 4 + 3] = 255;
    }
  } else if (colorSpace === 'DeviceRGB' || colorSpace === 'RGB') {
    // RGB -> RGBA
    for (let i = 0; i < pixelCount; i++) {
      rgba[i * 4] = data[i * 3] || 0;
      rgba[i * 4 + 1] = data[i * 3 + 1] || 0;
      rgba[i * 4 + 2] = data[i * 3 + 2] || 0;
      rgba[i * 4 + 3] = 255;
    }
  } else if (colorSpace === 'DeviceCMYK' || colorSpace === 'CMYK') {
    // CMYK -> RGB -> RGBA (simple conversion)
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
    // Already RGBA
    rgba.set(data);
  } else {
    // Assume RGB if unknown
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
 * Gets color space name from pdf.js color space object
 */
function getColorSpaceName(colorSpace: unknown): string {
  if (!colorSpace) return 'Unknown';
  
  if (typeof colorSpace === 'string') {
    return colorSpace;
  }
  
  // pdf.js ColorSpace object
  if (typeof colorSpace === 'object' && colorSpace !== null) {
    const cs = colorSpace as { name?: string; numComps?: number };
    if (cs.name) return cs.name;
    if (cs.numComps === 1) return 'DeviceGray';
    if (cs.numComps === 3) return 'DeviceRGB';
    if (cs.numComps === 4) return 'DeviceCMYK';
  }
  
  return 'Unknown';
}

// ============================================================================
// MAIN EXTRACTION FUNCTION
// ============================================================================

/**
 * Extract all embedded images from a PDF
 * Optimized for large PDFs with timeout handling and memory cleanup.
 * 
 * @param pdfData - PDF file as ArrayBuffer or Uint8Array
 * @param options - Extraction options
 * @returns Promise with extraction results
 */
export async function extractImagesFromPdf(
  pdfData: ArrayBuffer | Uint8Array,
  options: ExtractionOptions = {}
): Promise<ExtractionResult> {
  const {
    minWidth = 50,
    minHeight = 50,
    minArea = 10000, // 100x100 default
    skipAlpha = false,
    onProgress,
  } = options;

  const images: ExtractedImage[] = [];
  const warnings: string[] = [];
  let pagesWithImages = 0;
  let skippedPages = 0;
  let skippedImages = 0;
  
  // Cache of object IDs that have already failed - don't retry them
  const failedObjectCache = new Set<string>();

  console.log('[ImageExtractor] Starting image extraction...');
  console.log(`[ImageExtractor] Thresholds: minWidth=${minWidth}, minHeight=${minHeight}, minArea=${minArea}`);

  // Keep track of loadingTask for cleanup
  let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

  try {
    // IMPORTANT: Create a copy of the PDF data to avoid buffer detachment
    // pdf.js may transfer the buffer internally
    const inputBytes = pdfData instanceof ArrayBuffer 
      ? new Uint8Array(pdfData) 
      : pdfData;
    const pdfDataCopy = new Uint8Array(inputBytes.length);
    pdfDataCopy.set(inputBytes);
    
    // Load PDF document with stability options for large files
    loadingTask = pdfjsLib.getDocument({ 
      data: pdfDataCopy,
      // Required: Standard font data URL to prevent "Ensure standardFontDataUrl" warning
      standardFontDataUrl: STANDARD_FONT_DATA_URL,
      // Stability options for large/complex PDFs:
      stopAtErrors: true,        // Don't hang on corrupted objects
      disableFontFace: true,     // We don't need fonts for image extraction
    });
    
    // Monitor loading progress
    loadingTask.onProgress = (progress: { loaded: number; total: number }) => {
      if (progress.total > 0) {
        console.log(`[ImageExtractor] PDF loading: ${Math.round((progress.loaded / progress.total) * 100)}%`);
      }
    };
    
    const pdfDoc = await loadingTask.promise;
    const totalPages = pdfDoc.numPages;

    console.log(`[ImageExtractor] PDF loaded: ${totalPages} pages`);
    onProgress?.(0, totalPages, 'Starting extraction...');

    // Process each page with timeout protection
    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      const progressPct = Math.floor((pageNum / totalPages) * 100);
      onProgress?.(pageNum, totalPages, `[${progressPct}%] Processing page ${pageNum}/${totalPages}`);
      
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let page: any = null;
      
      try {
        // Get page with timeout
        page = await withTimeout(
          pdfDoc.getPage(pageNum), 
          PAGE_LOAD_TIMEOUT, 
          `getPage(${pageNum})`
        );
        
        // Get operator list with timeout
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ops: any = await withTimeout(
          page.getOperatorList(), 
          OPERATOR_LIST_TIMEOUT, 
          `getOperatorList(${pageNum})`
        );
        
        let pageImageCount = 0;
        let imageIndex = 0;

        // Find image painting operations
        for (let i = 0; i < ops.fnArray.length; i++) {
          const fn = ops.fnArray[i];
          
          // Check for image XObject operations
          const isImageOp = 
            fn === pdfjsLib.OPS.paintImageXObject ||
            fn === pdfjsLib.OPS.paintInlineImageXObject ||
            fn === pdfjsLib.OPS.paintImageMaskXObject;

          if (!isImageOp) continue;

          const args = ops.argsArray[i];
          if (!args || args.length === 0) continue;

          try {
            // Get image object name or data
            const objName = typeof args[0] === 'string' ? args[0] : `inline_${imageIndex}`;
            
            // Check if this object already failed before - skip immediately
            if (typeof args[0] === 'string' && failedObjectCache.has(args[0])) {
              // Don't even log - just skip silently to avoid log spam
              imageIndex++;
              continue;
            }
            
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let imgObj: any = null;
            
            // For inline images, data is directly in args
            if (args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) {
              imgObj = args[0];
            } 
            // For XObject images, use callback-based retrieval with fallback
            else if (typeof args[0] === 'string') {
              // Use shorter timeout for objects that look like shared/global (contain patterns like g_d)
              const isLikelyShared = args[0].includes('g_') || args[0].includes('_p');
              const timeout = isLikelyShared ? RETRY_TIMEOUT : IMAGE_OBJECT_TIMEOUT;
              
              try {
                imgObj = await getPdfJsObject(page, args[0], timeout, failedObjectCache);
              } catch (getObjError) {
                // Log but don't fail - skip this image and continue
                const errMsg = getObjError instanceof Error ? getObjError.message : 'Unknown error';
                // Only log first occurrence (not from cache)
                if (!errMsg.includes('previously failed')) {
                  console.warn(`[ImageExtractor] Skipping image "${objName}" on page ${pageNum}: ${errMsg}`);
                  warnings.push(`Page ${pageNum}: Skipped image "${objName}" - ${errMsg}`);
                }
                skippedImages++;
                imageIndex++;
                continue;
              }
            }

            if (!imgObj) {
              warnings.push(`Page ${pageNum}: Could not get image object "${objName}"`);
              imageIndex++;
              continue;
            }

            // Extract image dimensions and data
            const width = imgObj.width || imgObj.naturalWidth || 0;
            const height = imgObj.height || imgObj.naturalHeight || 0;

            // Skip if too small
            if (width < minWidth || height < minHeight || width * height < minArea) {
              console.log(`[ImageExtractor] Skipping small image: ${width}x${height} (page ${pageNum})`);
              continue;
            }

            // Get image data
            let imageData: ImageData;
            const bitsPerComponent = imgObj.bitsPerComponent || 8;
            const colorSpaceName = getColorSpaceName(imgObj.colorSpace);
            const hasAlpha = imgObj.kind === 2; // RGBAImage

            if (skipAlpha && hasAlpha) {
              console.log(`[ImageExtractor] Skipping alpha image: ${objName} (page ${pageNum})`);
              continue;
            }

            // Convert to ImageData
            if (imgObj.data) {
              imageData = rawBytesToImageData(
                imgObj.data,
                width,
                height,
                colorSpaceName,
                hasAlpha
              );
            } else if (imgObj.bitmap) {
              // ImageBitmap - draw to canvas to get data
              const canvas = new OffscreenCanvas(width, height);
              const ctx = canvas.getContext('2d');
              if (!ctx) throw new Error('Could not get canvas context');
              
              ctx.drawImage(imgObj.bitmap, 0, 0);
              imageData = ctx.getImageData(0, 0, width, height);
            } else {
              warnings.push(`Page ${pageNum}: Image "${objName}" has no extractable data`);
              continue;
            }

            // Add to results
            const extracted: ExtractedImage = {
              id: `page${pageNum}_img${imageIndex}`,
              pageNum,
              imageIndex,
              objName,
              imageData,
              width,
              height,
              bitsPerComponent,
              colorSpace: colorSpaceName,
              hasAlpha,
              originalSize: imgObj.data?.length,
            };

            images.push(extracted);
            pageImageCount++;
            imageIndex++;

            console.log(
              `[ImageExtractor] Found image: ${extracted.id} (${width}x${height}, ${colorSpaceName})`
            );

          } catch (imgError) {
            const msg = imgError instanceof Error ? imgError.message : 'Unknown error';
            warnings.push(`Page ${pageNum}: Error extracting image ${imageIndex}: ${msg}`);
            console.warn(`[ImageExtractor] Image extraction error:`, imgError);
            imageIndex++;
          }
        }

        if (pageImageCount > 0) {
          pagesWithImages++;
        }

      } catch (pageError) {
        // Page timeout or other error - skip this page and continue
        const msg = pageError instanceof Error ? pageError.message : 'Unknown error';
        warnings.push(`Page ${pageNum}: Skipped - ${msg}`);
        console.warn(`[ImageExtractor] Page ${pageNum} skipped:`, msg);
        skippedPages++;
      } finally {
        // IMPORTANT: Always cleanup page to free memory
        try { 
          page?.cleanup?.(); 
        } catch (cleanupErr) {
          console.warn(`[ImageExtractor] Page ${pageNum} cleanup error:`, cleanupErr);
        }
      }
      
      // Periodic cleanup and yield for large PDFs
      if (pageNum % CLEANUP_EVERY_N_PAGES === 0) {
        console.log(`[ImageExtractor] Batch cleanup at page ${pageNum}...`);
        try { 
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (pdfDoc as any).cleanup?.(); 
        } catch (e) {
          console.warn('[ImageExtractor] Document cleanup error:', e);
        }
      }
      
      // Yield to event loop every N pages to prevent UI freeze
      if (pageNum % YIELD_EVERY_N_PAGES === 0) {
        await yieldToEventLoop();
      }
    }

    console.log(`[ImageExtractor] Extraction complete: ${images.length} images from ${pagesWithImages} pages`);
    if (skippedPages > 0) {
      console.warn(`[ImageExtractor] Skipped ${skippedPages} pages due to errors/timeouts`);
    }
    if (skippedImages > 0) {
      console.warn(`[ImageExtractor] Skipped ${skippedImages} images (${failedObjectCache.size} unique objects failed)`);
    }

    // Final cleanup
    try {
      await loadingTask?.destroy();
    } catch (e) {
      console.warn('[ImageExtractor] LoadingTask destroy error:', e);
    }

    return {
      images,
      totalPages,
      pagesWithImages,
      warnings,
    };

  } catch (error) {
    // Cleanup on error
    try {
      await loadingTask?.destroy();
    } catch (e) {
      console.warn('[ImageExtractor] LoadingTask destroy error:', e);
    }
    
    console.error('[ImageExtractor] Fatal error:', error);
    throw new Error(
      `PDF image extraction failed: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Calculate total original size of extracted images
 */
export function calculateTotalImageSize(images: ExtractedImage[]): number {
  return images.reduce((sum, img) => {
    // Use original size if available, otherwise estimate from ImageData
    return sum + (img.originalSize || (img.width * img.height * 4));
  }, 0);
}
