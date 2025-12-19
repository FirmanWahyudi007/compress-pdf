/**
 * useHybridPdfCompressor Hook
 * 
 * A self-contained React hook for compressing PDF files using hybrid image-only mode.
 * This preserves text selectability and vector graphics while compressing embedded images.
 * 
 * Features:
 * - Pre-configured presets (low, balanced, high, maximum)
 * - Progress tracking with stages
 * - Automatic download
 * - Error handling
 * - Cancellation support (planned)
 * 
 * @example
 * ```tsx
 * import { useHybridPdfCompressor } from '@/hooks/useHybridPdfCompressor';
 * 
 * function MyComponent() {
 *   const { compress, isCompressing, progress, result, error, reset } = useHybridPdfCompressor();
 * 
 *   const handleFile = async (file: File) => {
 *     const result = await compress(file, 'balanced');
 *     if (result) {
 *       console.log(`Reduced by ${result.reduction}%`);
 *     }
 *   };
 * 
 *   return (
 *     <div>
 *       <input type="file" accept=".pdf" onChange={e => handleFile(e.target.files[0])} />
 *       {isCompressing && <p>Compressing... {progress.percentage}%</p>}
 *       {result && <p>Done! Reduced by {result.reduction}%</p>}
 *     </div>
 *   );
 * }
 * ```
 */

import { useState, useCallback, useRef } from 'react';
import { 
  compressHybridImageOnly, 
  type HybridCompressionSettings,
  type HybridCompressionResult,
  DEFAULT_HYBRID_SETTINGS 
} from '../utils/hybridImageOnly';

// ============================================================================
// TYPES
// ============================================================================

/** Available compression presets */
export type CompressionPreset = 'low' | 'balanced' | 'high' | 'maximum' | 'custom';

/** Progress stage during compression */
export type CompressionStage = 'idle' | 'reading' | 'extract' | 'compress' | 'replace' | 'qpdf' | 'done' | 'error';

/** Progress information */
export interface CompressionProgress {
  /** Current stage of compression */
  stage: CompressionStage;
  /** Progress percentage (0-100) */
  percentage: number;
  /** Human-readable message */
  message: string;
  /** Time elapsed in milliseconds */
  elapsedMs: number;
}

/** Compression result with additional metadata */
export interface CompressionResultWithMeta extends HybridCompressionResult {
  /** Original filename */
  originalName: string;
  /** Suggested output filename */
  outputName: string;
  /** Compression duration in milliseconds */
  durationMs: number;
  /** Blob URL for download (remember to revoke!) */
  blobUrl: string;
  /** Preset used */
  preset: CompressionPreset;
}

/** Hook options */
export interface UseHybridPdfCompressorOptions {
  /** Auto-download after compression */
  autoDownload?: boolean;
  /** Custom filename suffix (default: '_compressed') */
  filenameSuffix?: string;
  /** Callback when compression starts */
  onStart?: (file: File) => void;
  /** Callback on progress update */
  onProgress?: (progress: CompressionProgress) => void;
  /** Callback when compression completes */
  onComplete?: (result: CompressionResultWithMeta) => void;
  /** Callback on error */
  onError?: (error: Error) => void;
}

/** Hook return type */
export interface UseHybridPdfCompressorReturn {
  /** Compress a PDF file */
  compress: (file: File, preset?: CompressionPreset, customSettings?: Partial<HybridCompressionSettings>) => Promise<CompressionResultWithMeta | null>;
  /** Download the result (if not auto-downloaded) */
  download: () => void;
  /** Reset state */
  reset: () => void;
  /** Whether compression is in progress */
  isCompressing: boolean;
  /** Current progress */
  progress: CompressionProgress;
  /** Last compression result */
  result: CompressionResultWithMeta | null;
  /** Last error */
  error: Error | null;
  /** Available presets with descriptions */
  presets: typeof COMPRESSION_PRESETS;
  /** Get settings for a preset */
  getPresetSettings: (preset: CompressionPreset) => HybridCompressionSettings;
}

// ============================================================================
// PRESETS
// ============================================================================

/**
 * Pre-configured compression presets
 */
export const COMPRESSION_PRESETS = {
  low: {
    name: 'Low',
    description: 'Minimal compression, best quality',
    icon: '🔵',
    settings: {
      jpegQuality: 90,
      maxWidth: 2560,
      maxHeight: 2560,
      minImageSize: 50,
      runQpdfOptimization: true,
      qpdfSettings: {
        objectStreams: true,
        recompressFlate: false,
        optimizeImages: false,
        linearize: false,
      },
    } as HybridCompressionSettings,
  },
  balanced: {
    name: 'Balanced',
    description: 'Good compression with acceptable quality',
    icon: '🟢',
    settings: {
      jpegQuality: 75,
      maxWidth: 1920,
      maxHeight: 1920,
      minImageSize: 100,
      runQpdfOptimization: true,
      qpdfSettings: {
        objectStreams: true,
        recompressFlate: true,
        optimizeImages: false,
        linearize: false,
      },
    } as HybridCompressionSettings,
  },
  high: {
    name: 'High',
    description: 'Strong compression, reduced quality',
    icon: '🟡',
    settings: {
      jpegQuality: 60,
      maxWidth: 1440,
      maxHeight: 1440,
      minImageSize: 100,
      runQpdfOptimization: true,
      qpdfSettings: {
        objectStreams: true,
        recompressFlate: true,
        optimizeImages: false,
        linearize: false,
      },
    } as HybridCompressionSettings,
  },
  maximum: {
    name: 'Maximum',
    description: 'Aggressive compression, lower quality',
    icon: '🔴',
    settings: {
      jpegQuality: 45,
      maxWidth: 1280,
      maxHeight: 1280,
      minImageSize: 150,
      runQpdfOptimization: true,
      qpdfSettings: {
        objectStreams: true,
        recompressFlate: true,
        optimizeImages: false,
        linearize: true,
      },
    } as HybridCompressionSettings,
  },
  custom: {
    name: 'Custom',
    description: 'Use custom settings',
    icon: '⚙️',
    settings: DEFAULT_HYBRID_SETTINGS,
  },
} as const;

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Format bytes to human-readable string
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
}

/**
 * Format duration to human-readable string
 */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60000);
  const secs = Math.floor((ms % 60000) / 1000);
  return `${mins}m ${secs}s`;
}

/**
 * Generate output filename
 */
function generateOutputFilename(originalName: string, suffix: string): string {
  const lastDot = originalName.lastIndexOf('.');
  if (lastDot === -1) return `${originalName}${suffix}.pdf`;
  return `${originalName.substring(0, lastDot)}${suffix}.pdf`;
}

/**
 * Download a blob as a file
 */
function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ============================================================================
// HOOK IMPLEMENTATION
// ============================================================================

const initialProgress: CompressionProgress = {
  stage: 'idle',
  percentage: 0,
  message: 'Ready',
  elapsedMs: 0,
};

/**
 * React hook for hybrid PDF compression
 */
export function useHybridPdfCompressor(
  options: UseHybridPdfCompressorOptions = {}
): UseHybridPdfCompressorReturn {
  const {
    autoDownload = false,
    filenameSuffix = '_compressed',
    onStart,
    onProgress,
    onComplete,
    onError,
  } = options;

  // State
  const [isCompressing, setIsCompressing] = useState(false);
  const [progress, setProgress] = useState<CompressionProgress>(initialProgress);
  const [result, setResult] = useState<CompressionResultWithMeta | null>(null);
  const [error, setError] = useState<Error | null>(null);

  // Refs
  const startTimeRef = useRef<number>(0);
  const blobUrlRef = useRef<string | null>(null);

  /**
   * Get settings for a preset
   */
  const getPresetSettings = useCallback((preset: CompressionPreset): HybridCompressionSettings => {
    return { ...COMPRESSION_PRESETS[preset].settings };
  }, []);

  /**
   * Update progress with elapsed time
   */
  const updateProgress = useCallback((stage: CompressionStage, percentage: number, message: string) => {
    const elapsedMs = Date.now() - startTimeRef.current;
    const newProgress: CompressionProgress = { stage, percentage, message, elapsedMs };
    setProgress(newProgress);
    onProgress?.(newProgress);
  }, [onProgress]);

  /**
   * Reset state
   */
  const reset = useCallback(() => {
    // Revoke old blob URL if exists
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    
    setIsCompressing(false);
    setProgress(initialProgress);
    setResult(null);
    setError(null);
  }, []);

  /**
   * Download the result
   */
  const download = useCallback(() => {
    if (!result) return;
    
    // Convert Uint8Array to ArrayBuffer for Blob
    const buffer = result.bytes.buffer.slice(
      result.bytes.byteOffset, 
      result.bytes.byteOffset + result.bytes.byteLength
    ) as ArrayBuffer;
    const blob = new Blob([buffer], { type: 'application/pdf' });
    downloadBlob(blob, result.outputName);
  }, [result]);

  /**
   * Main compression function
   */
  const compress = useCallback(async (
    file: File,
    preset: CompressionPreset = 'balanced',
    customSettings?: Partial<HybridCompressionSettings>
  ): Promise<CompressionResultWithMeta | null> => {
    // Validate input
    if (!file || !file.name.toLowerCase().endsWith('.pdf')) {
      const err = new Error('Please select a valid PDF file');
      setError(err);
      onError?.(err);
      return null;
    }

    // Reset previous state
    reset();
    
    // Start compression
    setIsCompressing(true);
    startTimeRef.current = Date.now();
    onStart?.(file);

    try {
      // Stage 1: Reading file
      updateProgress('reading', 0, 'Reading PDF file...');
      
      const arrayBuffer = await file.arrayBuffer();
      
      if (arrayBuffer.byteLength === 0) {
        throw new Error('File is empty');
      }

      // Prepare settings
      const baseSettings = getPresetSettings(preset);
      const settings: HybridCompressionSettings = {
        ...baseSettings,
        ...customSettings,
        onProgress: (stage, pct, msg) => {
          updateProgress(stage as CompressionStage, pct, msg);
        },
      };

      // Stage 2-5: Compression (handled by compressHybridImageOnly)
      const compressionResult = await compressHybridImageOnly(arrayBuffer, settings);

      // Calculate duration
      const durationMs = Date.now() - startTimeRef.current;

      // Create blob URL - convert Uint8Array to ArrayBuffer for Blob
      const buffer = compressionResult.bytes.buffer.slice(
        compressionResult.bytes.byteOffset,
        compressionResult.bytes.byteOffset + compressionResult.bytes.byteLength
      ) as ArrayBuffer;
      const blob = new Blob([buffer], { type: 'application/pdf' });
      const blobUrl = URL.createObjectURL(blob);
      blobUrlRef.current = blobUrl;

      // Generate output filename
      const outputName = generateOutputFilename(file.name, filenameSuffix);

      // Create result with metadata
      const resultWithMeta: CompressionResultWithMeta = {
        ...compressionResult,
        originalName: file.name,
        outputName,
        durationMs,
        blobUrl,
        preset,
      };

      // Update state
      setResult(resultWithMeta);
      updateProgress('done', 100, `Compression complete! Reduced by ${compressionResult.reduction}%`);
      
      // Auto-download if enabled
      if (autoDownload) {
        downloadBlob(blob, outputName);
      }

      // Callback
      onComplete?.(resultWithMeta);

      return resultWithMeta;

    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      setError(error);
      updateProgress('error', 0, `Error: ${error.message}`);
      onError?.(error);
      return null;

    } finally {
      setIsCompressing(false);
    }
  }, [
    reset, 
    updateProgress, 
    getPresetSettings, 
    filenameSuffix, 
    autoDownload, 
    onStart, 
    onComplete, 
    onError
  ]);

  return {
    compress,
    download,
    reset,
    isCompressing,
    progress,
    result,
    error,
    presets: COMPRESSION_PRESETS,
    getPresetSettings,
  };
}

// ============================================================================
// STANDALONE FUNCTION (Non-React)
// ============================================================================

/**
 * Compress PDF without React hook (for use in workers or non-React contexts)
 * 
 * @example
 * ```ts
 * import { compressPdfWithPreset } from '@/hooks/useHybridPdfCompressor';
 * 
 * const result = await compressPdfWithPreset(file, 'balanced', {
 *   onProgress: (stage, pct, msg) => console.log(`${stage}: ${pct}% - ${msg}`)
 * });
 * ```
 */
export async function compressPdfWithPreset(
  file: File | ArrayBuffer | Uint8Array,
  preset: CompressionPreset = 'balanced',
  options?: {
    customSettings?: Partial<HybridCompressionSettings>;
    onProgress?: (stage: string, percentage: number, message: string) => void;
  }
): Promise<HybridCompressionResult> {
  // Get preset settings
  const settings: HybridCompressionSettings = {
    ...COMPRESSION_PRESETS[preset].settings,
    ...options?.customSettings,
    onProgress: options?.onProgress,
  };

  // Get array buffer
  let arrayBuffer: ArrayBuffer;
  if (file instanceof File) {
    arrayBuffer = await file.arrayBuffer();
  } else if (file instanceof ArrayBuffer) {
    arrayBuffer = file;
  } else {
    // For Uint8Array, create a proper ArrayBuffer copy
    arrayBuffer = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
  }

  return compressHybridImageOnly(arrayBuffer, settings);
}

// ============================================================================
// EXPORTS
// ============================================================================

export default useHybridPdfCompressor;

// Re-export types from hybridImageOnly for convenience
export type { HybridCompressionSettings, HybridCompressionResult } from '../utils/hybridImageOnly';
