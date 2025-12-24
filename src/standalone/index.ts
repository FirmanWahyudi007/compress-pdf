/**
 * Standalone PDF Image Compressor
 * 
 * Self-contained module for compressing PDF images without external dependencies
 * on QPDF or other tools. Simply copy this folder to any project.
 * 
 * Features:
 * - Preset-based compression (low, balanced, high, maximum)
 * - Preserves text and vector graphics
 * - Uses mozjpeg for high-quality JPEG encoding
 * - React hook included for easy integration
 * 
 * Required npm dependencies:
 * - pdfjs-dist
 * - pdf-lib  
 * - @jsquash/jpeg
 * 
 * @example
 * ```tsx
 * import { useStandalonePdfCompressor, compressPdfWithPreset, PRESETS } from './standalone';
 * 
 * // Using the hook
 * const { compress, isCompressing, progress, result, error } = useStandalonePdfCompressor();
 * await compress(file, 'balanced');
 * 
 * // Or use the function directly
 * const result = await compressPdfWithPreset(file, 'high');
 * ```
 */

// Export main compression function and types
export { 
  compressPdfWithPreset,
  compressPdf,
  PRESETS,
  type CompressionPreset,
  type CompressionSettings,
  type CompressionResult,
  type CompressionStats,
  type ProgressCallback,
} from './compressor';

// Export React hook
export {
  useStandalonePdfCompressor,
  type UseStandalonePdfCompressorReturn,
  type CompressionProgress,
} from './useCompressor';

// Export utility functions
export {
  formatBytes,
  downloadBlob,
} from './utils';
