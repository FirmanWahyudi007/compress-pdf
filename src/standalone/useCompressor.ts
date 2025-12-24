import { useState, useCallback, useRef } from 'react';
import { 
  compressPdfWithPreset, 
  compressPdf,
  PRESETS,
  type CompressionPreset,
  type CompressionSettings,
  type CompressionResult,
} from './compressor';
import { downloadBlob } from './utils';

export interface CompressionProgress {
  /** Current stage: 'extract' | 'compress' | 'replace' | 'done' */
  stage: string;
  /** Progress percentage (0-100) */
  percent: number;
  /** Human-readable message */
  message: string;
}

export interface UseStandalonePdfCompressorReturn {
  /** Compress a PDF file with a preset */
  compress: (
    file: File | ArrayBuffer | Uint8Array, 
    preset?: CompressionPreset
  ) => Promise<CompressionResult | null>;
  
  /** Compress a PDF file with custom settings */
  compressCustom: (
    file: File | ArrayBuffer | Uint8Array, 
    settings: CompressionSettings
  ) => Promise<CompressionResult | null>;
  
  /** Whether compression is in progress */
  isCompressing: boolean;
  
  /** Current progress information */
  progress: CompressionProgress;
  
  /** Result of the last compression (null if none or error) */
  result: CompressionResult | null;
  
  /** Error message if compression failed */
  error: string | null;
  
  /** Reset state to initial values */
  reset: () => void;
  
  /** Download the compressed PDF */
  download: (filename?: string) => void;
  
  /** Available presets */
  presets: typeof PRESETS;
  
  /** Get preset info as readable string */
  getPresetInfo: (preset: CompressionPreset) => string;
}

const initialProgress: CompressionProgress = {
  stage: 'idle',
  percent: 0,
  message: '',
};

/**
 * React hook for PDF compression with presets
 */
export function useStandalonePdfCompressor(): UseStandalonePdfCompressorReturn {
  const [isCompressing, setIsCompressing] = useState(false);
  const [progress, setProgress] = useState<CompressionProgress>(initialProgress);
  const [result, setResult] = useState<CompressionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  
  // Store the original filename for download
  const originalFilename = useRef<string>('');

  const reset = useCallback(() => {
    setIsCompressing(false);
    setProgress(initialProgress);
    setResult(null);
    setError(null);
    originalFilename.current = '';
  }, []);

  const handleProgress = useCallback((stage: string, percent: number, message: string) => {
    setProgress({ stage, percent, message });
  }, []);

  const compress = useCallback(async (
    file: File | ArrayBuffer | Uint8Array,
    preset: CompressionPreset = 'balanced'
  ): Promise<CompressionResult | null> => {
    reset();
    setIsCompressing(true);
    
    // Store filename if it's a File
    if (file instanceof File) {
      originalFilename.current = file.name;
    }

    try {
      const compressionResult = await compressPdfWithPreset(file, preset, handleProgress);
      setResult(compressionResult);
      return compressionResult;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Compression failed';
      setError(errorMessage);
      console.error('[Hook] Compression error:', err);
      return null;
    } finally {
      setIsCompressing(false);
    }
  }, [reset, handleProgress]);

  const compressCustom = useCallback(async (
    file: File | ArrayBuffer | Uint8Array,
    settings: CompressionSettings
  ): Promise<CompressionResult | null> => {
    reset();
    setIsCompressing(true);
    
    if (file instanceof File) {
      originalFilename.current = file.name;
    }

    try {
      const compressionResult = await compressPdf(file, settings, handleProgress);
      setResult(compressionResult);
      return compressionResult;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Compression failed';
      setError(errorMessage);
      console.error('[Hook] Compression error:', err);
      return null;
    } finally {
      setIsCompressing(false);
    }
  }, [reset, handleProgress]);

  const download = useCallback((filename?: string) => {
    if (!result) {
      console.warn('[Hook] No result to download');
      return;
    }
    
    const downloadName = filename 
      || originalFilename.current.replace('.pdf', '_compressed.pdf') 
      || 'compressed.pdf';
    
    downloadBlob(result.blob, downloadName);
  }, [result]);

  const getPresetInfo = useCallback((preset: CompressionPreset): string => {
    const settings = PRESETS[preset];
    return `Quality: ${settings.jpegQuality}%, Max: ${settings.maxWidth}px`;
  }, []);

  return {
    compress,
    compressCustom,
    isCompressing,
    progress,
    result,
    error,
    reset,
    download,
    presets: PRESETS,
    getPresetInfo,
  };
}
