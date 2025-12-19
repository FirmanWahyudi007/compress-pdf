/**
 * Hybrid Image-Only Compression
 * 
 * This mode compresses embedded images in a PDF WITHOUT rasterizing pages.
 * Text and vector graphics remain intact and selectable.
 * 
 * Process:
 * 1. Extract all image XObjects from PDF using pdf.js
 * 2. Downscale large images to maxWidth/maxHeight
 * 3. Re-encode as JPEG using mozjpeg (high quality, small size)
 * 4. Replace image streams in PDF using pdf-lib
 * 5. Run QPDF for structural optimization
 */

import { PDFDocument, PDFName, PDFStream, PDFDict, PDFRawStream } from 'pdf-lib';
import mozjpegEncode, { init as initMozjpegEncoder } from '@jsquash/jpeg/encode';
import mozjpegEncWasmUrl from '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm?url';
import { 
  extractImagesFromPdf,
  calculateTotalImageSize 
} from './pdfImageExtractor';
import type { ExtractedImage } from './pdfImageExtractor';
import { runQpdfOptimize } from './qpdfOptimize';
import type { QpdfOptimizeSettings } from './qpdfOptimize';
import { formatBytes } from './compressPdf';

// ============================================================================
// PDF VALIDATION HELPER
// ============================================================================

/**
 * Assert that bytes represent a valid PDF (check header)
 */
function assertValidPdf(bytes: Uint8Array, context: string = ''): void {
  if (!bytes || bytes.length === 0) {
    throw new Error(`[${context}] PDF bytes are empty (0 bytes)`);
  }
  
  // Check PDF signature: %PDF-
  const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]);
  if (signature !== '%PDF-') {
    throw new Error(`[${context}] No PDF header found. Got: "${signature}" (expected "%PDF-")`);
  }
}

/**
 * Safely copy Uint8Array to avoid detached buffer issues
 * Always creates a NEW ArrayBuffer - never reuses the source buffer
 */
function safeCopy(bytes: Uint8Array): Uint8Array {
  // Check if input is valid
  if (!bytes || bytes.length === 0) {
    console.warn('[safeCopy] Input is empty or null');
    return new Uint8Array(0);
  }
  
  // Check if buffer is detached (byteLength will be 0 if detached)
  if (bytes.buffer.byteLength === 0 && bytes.length > 0) {
    console.error('[safeCopy] Input buffer is DETACHED! length:', bytes.length, 'buffer.byteLength:', bytes.buffer.byteLength);
    throw new Error('Cannot copy from detached ArrayBuffer');
  }
  
  // Create a completely new ArrayBuffer and copy data
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy;
}

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

export interface HybridCompressionSettings {
  /** JPEG quality 0-100 (will be used as-is, mozjpeg handles it well) */
  jpegQuality: number;
  /** Maximum width for images (larger will be downscaled) */
  maxWidth: number;
  /** Maximum height for images (larger will be downscaled) */
  maxHeight: number;
  /** Minimum image dimension to process (skip tiny images) */
  minImageSize: number;
  /** Whether to run QPDF optimization after image replacement */
  runQpdfOptimization: boolean;
  /** QPDF settings (if runQpdfOptimization is true) */
  qpdfSettings?: Partial<QpdfOptimizeSettings>;
  /** Progress callback */
  onProgress?: (stage: string, progress: number, message: string) => void;
}

export interface HybridCompressionResult {
  /** Compressed PDF bytes */
  bytes: Uint8Array;
  /** Original PDF size */
  originalSize: number;
  /** Size after image compression */
  sizeAfterImages: number;
  /** Final size (after QPDF if enabled) */
  finalSize: number;
  /** Total reduction percentage */
  reduction: number;
  /** Statistics */
  stats: {
    totalImages: number;
    imagesCompressed: number;
    imagesSkipped: number;
    imagesFailed: number;
    originalImageSize: number;
    compressedImageSize: number;
  };
  /** Any warnings */
  warnings: string[];
}

export const DEFAULT_HYBRID_SETTINGS: HybridCompressionSettings = {
  jpegQuality: 75,
  maxWidth: 1920,
  maxHeight: 1920,
  minImageSize: 100,
  runQpdfOptimization: true,
  qpdfSettings: {
    objectStreams: true,
    recompressFlate: true,
    optimizeImages: false, // We already optimized images
    linearize: false,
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
      console.log('[Hybrid] Initializing mozjpeg...');
      const wasmResponse = await fetch(mozjpegEncWasmUrl);
      if (!wasmResponse.ok) {
        throw new Error(`Failed to fetch WASM: ${wasmResponse.status}`);
      }
      
      const wasmBuffer = await wasmResponse.arrayBuffer();
      const wasmModule = await WebAssembly.compile(wasmBuffer);
      await initMozjpegEncoder(wasmModule);
      
      mozjpegInitialized = true;
      console.log('[Hybrid] mozjpeg initialized successfully');
    } catch (error) {
      console.error('[Hybrid] Failed to initialize mozjpeg:', error);
      mozjpegInitialized = false;
    }
  })();
  
  await mozjpegInitPromise;
  return mozjpegInitialized;
}

// ============================================================================
// IMAGE PROCESSING FUNCTIONS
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
  
  // Check if downscaling needed
  if (width <= maxWidth && height <= maxHeight) {
    return imageData;
  }
  
  // Calculate scale factor
  const scaleX = maxWidth / width;
  const scaleY = maxHeight / height;
  const scale = Math.min(scaleX, scaleY);
  
  const newWidth = Math.floor(width * scale);
  const newHeight = Math.floor(height * scale);
  
  console.log(`[Hybrid] Downscaling: ${width}x${height} → ${newWidth}x${newHeight} (${(scale * 100).toFixed(0)}%)`);
  
  // Use OffscreenCanvas for resizing (with bilinear interpolation)
  const srcCanvas = new OffscreenCanvas(width, height);
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) throw new Error('Could not get source canvas context');
  srcCtx.putImageData(imageData, 0, 0);
  
  const dstCanvas = new OffscreenCanvas(newWidth, newHeight);
  const dstCtx = dstCanvas.getContext('2d');
  if (!dstCtx) throw new Error('Could not get destination canvas context');
  
  // High quality resize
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
  settings: HybridCompressionSettings
): Promise<{ jpegBytes: Uint8Array; newWidth: number; newHeight: number } | null> {
  try {
    // Downscale if needed
    const scaled = downscaleImage(
      image.imageData,
      settings.maxWidth,
      settings.maxHeight
    );
    
    // Encode to JPEG
    const jpegBytes = await encodeToJpeg(scaled, settings.jpegQuality);
    
    return {
      jpegBytes,
      newWidth: scaled.width,
      newHeight: scaled.height,
    };
  } catch (error) {
    console.error(`[Hybrid] Failed to process image ${image.id}:`, error);
    return null;
  }
}

// ============================================================================
// PDF IMAGE REPLACEMENT
// ============================================================================

/**
 * Find and replace image XObjects in PDF
 * This is complex because pdf-lib doesn't have direct XObject replacement API
 */
async function replaceImagesInPdf(
  pdfBytes: Uint8Array,
  processedImages: Map<string, { jpegBytes: Uint8Array; width: number; height: number }>
): Promise<Uint8Array> {
  console.log(`[Hybrid] Replacing ${processedImages.size} images in PDF...`);
  
  const pdfDoc = await PDFDocument.load(safeCopy(pdfBytes), { 
    updateMetadata: false,
    ignoreEncryption: true,
  });
  
  const pages = pdfDoc.getPages();
  let replacedCount = 0;
  
  for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
    const page = pages[pageIdx];
    const pageNum = pageIdx + 1;
    
    // Get page resources
    const resources = page.node.Resources();
    if (!resources) continue;
    
    // Get XObject dictionary
    const xObjectDict = resources.get(PDFName.of('XObject'));
    if (!xObjectDict || !(xObjectDict instanceof PDFDict)) continue;
    
    // Iterate through XObjects
    const xObjectNames = xObjectDict.keys();
    
    for (const name of xObjectNames) {
      const xObject = xObjectDict.get(name);
      if (!xObject) continue;
      
      // Get object name for logging
      const objName = name instanceof PDFName 
        ? name.asString().replace('/', '') 
        : String(name);
      
      // Find matching processed image by page number
      let matchedKey: string | null = null;
      for (const key of processedImages.keys()) {
        // Match by page number and any image index
        if (key.startsWith(`page${pageNum}_img`)) {
          // Simple matching - take first available for this page
          // More sophisticated matching would track XObject names
          matchedKey = key;
          break;
        }
      }
      
      if (!matchedKey) continue;
      
      const processed = processedImages.get(matchedKey);
      if (!processed) continue;
      
      try {
        // Get the original XObject stream
        const origStream = xObjectDict.get(name);
        if (!(origStream instanceof PDFStream) && !(origStream instanceof PDFRawStream)) {
          continue;
        }
        
        // Create new image stream with JPEG data
        // We need to update the stream contents and dictionary
        const context = pdfDoc.context;
        
        // Create JPEG stream
        const jpegStream = context.stream(processed.jpegBytes, {
          Type: PDFName.of('XObject'),
          Subtype: PDFName.of('Image'),
          Width: processed.width,
          Height: processed.height,
          ColorSpace: PDFName.of('DeviceRGB'),
          BitsPerComponent: 8,
          Filter: PDFName.of('DCTDecode'), // JPEG filter
          Length: processed.jpegBytes.length,
        });
        
        // Register the new stream
        const jpegRef = context.register(jpegStream);
        
        // Replace in XObject dictionary
        xObjectDict.set(name, jpegRef);
        
        replacedCount++;
        processedImages.delete(matchedKey); // Remove so we don't double-use
        
        console.log(`[Hybrid] Replaced XObject "${objName}" on page ${pageNum}`);
        
      } catch (replaceError) {
        console.warn(`[Hybrid] Failed to replace XObject "${objName}":`, replaceError);
      }
    }
  }
  
  console.log(`[Hybrid] Replaced ${replacedCount} images`);
  
  // Save the modified PDF
  const result = await pdfDoc.save({
    useObjectStreams: true,
  });
  
  // Validate result
  if (!result || result.length === 0) {
    throw new Error('PDFDocument.save() returned empty result');
  }
  
  return result;
}

/**
 * Alternative approach: Create new PDF and copy content with compressed images
 * This is more reliable but may lose some PDF features
 */
async function replaceImagesSimple(
  originalPdfBytes: Uint8Array,
  compressedImages: Array<{ id: string; jpegBytes: Uint8Array; width: number; height: number; pageNum: number }>
): Promise<Uint8Array> {
  console.log(`[Hybrid] Using simple replacement for ${compressedImages.length} images...`);
  
  // Group images by page
  const imagesByPage = new Map<number, typeof compressedImages>();
  for (const img of compressedImages) {
    const list = imagesByPage.get(img.pageNum) || [];
    list.push(img);
    imagesByPage.set(img.pageNum, list);
  }
  
  // Load original PDF with safe copy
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
    
    // Replace XObjects one by one
    for (let i = 0; i < Math.min(images.length, xObjectNames.length); i++) {
      const img = images[i];
      const name = xObjectNames[i];
      
      try {
        // Validate JPEG bytes before embedding
        if (!img.jpegBytes || img.jpegBytes.length === 0) {
          console.warn(`[Hybrid] Skipping image ${i} on page ${pageNum}: empty JPEG bytes`);
          continue;
        }
        
        // Embed new JPEG image using a safe copy
        const embeddedImg = await pdfDoc.embedJpg(safeCopy(img.jpegBytes));
        
        // Get the reference to the embedded image
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const imgRef = (embeddedImg as any).ref;
        
        if (imgRef) {
          xObjectDict.set(name, imgRef);
          replacedCount++;
          console.log(`[Hybrid] Replaced image ${i} on page ${pageNum}`);
        } else {
          console.warn(`[Hybrid] Image ${i} on page ${pageNum}: no ref available`);
        }
      } catch (err) {
        console.warn(`[Hybrid] Could not replace image ${i} on page ${pageNum}:`, err);
      }
    }
  }
  
  console.log(`[Hybrid] Simple replacement completed: ${replacedCount} images replaced`);
  
  const result = await pdfDoc.save({ useObjectStreams: true });
  
  // Validate result
  if (!result || result.length === 0) {
    throw new Error('PDFDocument.save() returned empty result');
  }
  
  return result;
}

// ============================================================================
// MAIN COMPRESSION FUNCTION
// ============================================================================

/**
 * Compress PDF by only compressing embedded images
 * Preserves text and vector graphics
 */
export async function compressHybridImageOnly(
  pdfData: ArrayBuffer | Uint8Array,
  settings: Partial<HybridCompressionSettings> = {}
): Promise<HybridCompressionResult> {
  const config: HybridCompressionSettings = {
    ...DEFAULT_HYBRID_SETTINGS,
    ...settings,
  };
  
  const originalSize = pdfData.byteLength;
  
  // IMPORTANT: Create a safe copy to avoid ArrayBuffer detachment issues
  const pdfBytes = safeCopy(
    pdfData instanceof ArrayBuffer 
      ? new Uint8Array(pdfData) 
      : pdfData
  );
  
  // Validate input PDF
  assertValidPdf(pdfBytes, 'input');
  
  const warnings: string[] = [];
  const stats = {
    totalImages: 0,
    imagesCompressed: 0,
    imagesSkipped: 0,
    imagesFailed: 0,
    originalImageSize: 0,
    compressedImageSize: 0,
  };

  console.log('[Hybrid] ====== Starting Hybrid Image-Only Compression ======');
  console.log(`[Hybrid] Original size: ${formatBytes(originalSize)}`);
  console.log(`[Hybrid] Settings:`, config);
  
  config.onProgress?.('extract', 0, 'Extracting images from PDF...');
  
  // Step 1: Extract images from PDF
  console.log('[Hybrid] Step 1: Extracting images...');
  const extraction = await extractImagesFromPdf(pdfBytes, {
    minWidth: config.minImageSize,
    minHeight: config.minImageSize,
    minArea: config.minImageSize * config.minImageSize,
    onProgress: (current, total, msg) => {
      config.onProgress?.('extract', (current / total) * 100, msg);
    },
  });
  
  stats.totalImages = extraction.images.length;
  stats.originalImageSize = calculateTotalImageSize(extraction.images);
  warnings.push(...extraction.warnings);
  
  console.log(`[Hybrid] Found ${stats.totalImages} images (${formatBytes(stats.originalImageSize)} total)`);
  
  if (stats.totalImages === 0) {
    console.log('[Hybrid] No images to compress, running QPDF only...');
    
    if (config.runQpdfOptimization) {
      config.onProgress?.('qpdf', 0, 'Running QPDF optimization...');
      const qpdfResult = await runQpdfOptimize(safeCopy(pdfBytes), {
        ...config.qpdfSettings,
        optimizeImages: false,
      });
      
      // Validate QPDF result
      const resultBytes = (qpdfResult.bytes && qpdfResult.bytes.length > 0) 
        ? qpdfResult.bytes 
        : safeCopy(pdfBytes);
      
      return {
        bytes: resultBytes,
        originalSize,
        sizeAfterImages: originalSize,
        finalSize: resultBytes.length,
        reduction: Math.round((1 - resultBytes.length / originalSize) * 100),
        stats,
        warnings,
      };
    }
    
    return {
      bytes: safeCopy(pdfBytes),
      originalSize,
      sizeAfterImages: originalSize,
      finalSize: originalSize,
      reduction: 0,
      stats,
      warnings,
    };
  }
  
  // Step 2: Process each image (downscale + JPEG encode)
  console.log('[Hybrid] Step 2: Compressing images...');
  config.onProgress?.('compress', 0, 'Compressing images...');
  
  const compressedImages: Array<{
    id: string;
    jpegBytes: Uint8Array;
    width: number;
    height: number;
    pageNum: number;
    originalSize: number;
    compressedSize: number;
  }> = [];
  
  for (let i = 0; i < extraction.images.length; i++) {
    const image = extraction.images[i];
    const progress = ((i + 1) / extraction.images.length) * 100;
    config.onProgress?.('compress', progress, `Compressing image ${i + 1}/${extraction.images.length}`);
    
    console.log(`[Hybrid] Processing image ${image.id}: ${image.width}x${image.height}`);
    
    const result = await processImage(image, config);
    
    if (result) {
      const originalPixelSize = image.width * image.height * 4;
      
      compressedImages.push({
        id: image.id,
        jpegBytes: result.jpegBytes,
        width: result.newWidth,
        height: result.newHeight,
        pageNum: image.pageNum,
        originalSize: image.originalSize || originalPixelSize,
        compressedSize: result.jpegBytes.length,
      });
      
      stats.imagesCompressed++;
      stats.compressedImageSize += result.jpegBytes.length;
      
      console.log(
        `[Hybrid] Image ${image.id}: ${formatBytes(image.originalSize || originalPixelSize)} → ${formatBytes(result.jpegBytes.length)}`
      );
    } else {
      stats.imagesFailed++;
      warnings.push(`Failed to compress image ${image.id}`);
    }
  }
  
  console.log(`[Hybrid] Compressed ${stats.imagesCompressed} images`);
  console.log(`[Hybrid] Image size: ${formatBytes(stats.originalImageSize)} → ${formatBytes(stats.compressedImageSize)}`);
  
  // Step 3: Replace images in PDF
  console.log('[Hybrid] Step 3: Replacing images in PDF...');
  config.onProgress?.('replace', 0, 'Replacing images in PDF...');
  
  let modifiedPdf: Uint8Array;
  
  // Use a fresh copy of pdfBytes for replacement to avoid detachment
  const pdfBytesForReplacement = safeCopy(pdfBytes);
  
  try {
    modifiedPdf = await replaceImagesSimple(pdfBytesForReplacement, compressedImages);
    
    // Validate result
    if (!modifiedPdf || modifiedPdf.length === 0) {
      throw new Error('replaceImagesSimple returned empty result');
    }
    assertValidPdf(modifiedPdf, 'after replaceImagesSimple');
    
  } catch (replaceError) {
    console.warn('[Hybrid] Simple replacement failed, trying advanced method...', replaceError);
    
    const processedMap = new Map<string, { jpegBytes: Uint8Array; width: number; height: number }>();
    for (const img of compressedImages) {
      processedMap.set(img.id, {
        jpegBytes: img.jpegBytes,
        width: img.width,
        height: img.height,
      });
    }
    
    // Use another fresh copy for the second attempt
    const pdfBytesForAdvanced = safeCopy(pdfBytes);
    
    try {
      modifiedPdf = await replaceImagesInPdf(pdfBytesForAdvanced, processedMap);
      
      // Validate result
      if (!modifiedPdf || modifiedPdf.length === 0) {
        throw new Error('replaceImagesInPdf returned empty result');
      }
      assertValidPdf(modifiedPdf, 'after replaceImagesInPdf');
      
    } catch (advancedError) {
      console.error('[Hybrid] Both replacement methods failed:', advancedError);
      warnings.push('Image replacement failed, returning original PDF');
      modifiedPdf = safeCopy(pdfBytes); // Return a copy of original
    }
  }
  
  const sizeAfterImages = modifiedPdf.length;
  console.log(`[Hybrid] Size after image replacement: ${formatBytes(sizeAfterImages)}`);
  
  // Step 4: Run QPDF optimization (optional)
  let finalPdf = modifiedPdf;
  
  if (config.runQpdfOptimization) {
    console.log('[Hybrid] Step 4: Running QPDF optimization...');
    config.onProgress?.('qpdf', 0, 'Running structural optimization...');
    
    try {
      // Pass a safe copy to QPDF worker to avoid detachment
      const qpdfResult = await runQpdfOptimize(safeCopy(modifiedPdf), {
        ...config.qpdfSettings,
        optimizeImages: false, // We already optimized images
      });
      
      // Validate QPDF result
      if (qpdfResult.bytes && qpdfResult.bytes.length > 0) {
        assertValidPdf(qpdfResult.bytes, 'after QPDF');
        finalPdf = qpdfResult.bytes;
      } else {
        console.warn('[Hybrid] QPDF returned empty result, using pre-QPDF result');
        warnings.push('QPDF returned empty result');
      }
      
      if (qpdfResult.warning) {
        warnings.push(qpdfResult.warning);
      }
      
      console.log(`[Hybrid] QPDF result: ${formatBytes(finalPdf.length)}`);
    } catch (qpdfError) {
      console.warn('[Hybrid] QPDF optimization failed:', qpdfError);
      warnings.push('QPDF optimization failed, using non-optimized result');
    }
  }
  
  const finalSize = finalPdf.length;
  const reduction = Math.round((1 - finalSize / originalSize) * 100);
  
  // Safety check: if result is larger, return original
  if (finalSize > originalSize * 1.02) {
    console.warn(`[Hybrid] Result (${formatBytes(finalSize)}) is larger than original (${formatBytes(originalSize)})`);
    console.warn('[Hybrid] Returning original PDF');
    warnings.push('Compression increased file size, returning original');
    
    return {
      bytes: safeCopy(pdfBytes), // Return a safe copy
      originalSize,
      sizeAfterImages: originalSize,
      finalSize: originalSize,
      reduction: 0,
      stats,
      warnings,
    };
  }
  
  console.log('[Hybrid] ====== Compression Summary ======');
  console.log(`[Hybrid] Original: ${formatBytes(originalSize)}`);
  console.log(`[Hybrid] After images: ${formatBytes(sizeAfterImages)}`);
  console.log(`[Hybrid] Final: ${formatBytes(finalSize)}`);
  console.log(`[Hybrid] Reduction: ${reduction}%`);
  console.log(`[Hybrid] Images: ${stats.imagesCompressed}/${stats.totalImages} compressed`);
  console.log('[Hybrid] ================================');
  
  config.onProgress?.('done', 100, 'Compression complete!');
  
  return {
    bytes: finalPdf,
    originalSize,
    sizeAfterImages,
    finalSize,
    reduction,
    stats,
    warnings,
  };
}
