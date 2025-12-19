import React, { useState, useRef, useEffect } from 'react';
import {
  compressPdfToImages,
  compressPdfWithPdfLibOnly,
  compressPdfImagesInPlace,
  compressPdfViaApi,
  uploadPdfForCompression,
  checkCompressionStatus,
  formatBytes,
  calculateReduction,
  compressHybridImageOnly,
  DEFAULT_HYBRID_SETTINGS,
} from '../utils/compressPdf';
import type { HybridCompressionSettings } from '../utils/compressPdf';
import {
  runQpdfOptimize,
  DEFAULT_QPDF_SETTINGS,
} from '../utils/qpdfOptimize';
import type { QpdfOptimizeSettings } from '../utils/qpdfOptimize';
import type { ApiCompressionOptions } from '../utils/compressPdf';

type CompressionMode = 'pdf-lib-only' | 'image-based' | 'images-in-place' | 'hybrid-image-only' | 'qpdf-optimize' | 'api-based';
type CompressionPreset = 'text-document' | 'mixed-content' | 'scanned-document' | 'hybrid-preserve-text' | 'qpdf-preserve-text' | 'custom';

interface PresetConfig {
  mode: CompressionMode;
  quality: number;
  scale: number;
  dpi: number;
  maxWidth: number;
  maxHeight: number;
  aggressiveCompression: boolean;
  description: string;
  bestFor: string;
  // QPDF-specific settings
  qpdfSettings?: QpdfOptimizeSettings;
  // Hybrid-specific settings
  hybridSettings?: HybridCompressionSettings;
}

const PRESETS: Record<CompressionPreset, PresetConfig> = {
  'text-document': {
    mode: 'pdf-lib-only',
    quality: 0.7,
    scale: 1.5,
    dpi: 150,
    maxWidth: 1920,
    maxHeight: 1080,
    aggressiveCompression: false,
    description: 'Optimizes PDF structure without converting to images. Text remains selectable.',
    bestFor: 'Reports, contracts, documents with mostly text',
  },
  'qpdf-preserve-text': {
    mode: 'qpdf-optimize',
    quality: 0.7,
    scale: 1.5,
    dpi: 150,
    maxWidth: 1920,
    maxHeight: 1080,
    aggressiveCompression: false,
    description: 'Uses QPDF to optimize PDF structure and compress embedded images. Text and vectors remain intact.',
    bestFor: 'Documents with photos/images where you want to keep text selectable',
    qpdfSettings: {
      ...DEFAULT_QPDF_SETTINGS,
      jpegQuality: 65,        // Will be clamped to 35-85 internally
      optimizeImages: true,
      recompressFlate: true,
      objectStreams: true,
      linearize: false,
      minImageWidth: 400,     // Skip small icons/logos
      minImageHeight: 400,
      minImageArea: 250000,   // ~500x500 minimum
    },
  },
  'hybrid-preserve-text': {
    mode: 'hybrid-image-only',
    quality: 0.75,
    scale: 1.5,
    dpi: 150,
    maxWidth: 1920,
    maxHeight: 1920,
    aggressiveCompression: false,
    description: 'Extracts and recompresses embedded images using mozjpeg. Text and vectors stay intact. Best compression with text preservation.',
    bestFor: 'PDFs with photos where you need maximum compression while keeping text selectable',
    hybridSettings: {
      ...DEFAULT_HYBRID_SETTINGS,
      jpegQuality: 75,
      maxWidth: 1920,
      maxHeight: 1920,
      minImageSize: 100,
      runQpdfOptimization: true,
    },
  },
  'mixed-content': {
    mode: 'images-in-place',
    quality: 0.5,
    scale: 1.5,
    dpi: 120,
    maxWidth: 1600,
    maxHeight: 1600,
    aggressiveCompression: false,
    description: 'Smart compression: preserves text pages, compresses image-heavy pages.',
    bestFor: 'Presentations, brochures, documents with text and images',
  },
  'scanned-document': {
    mode: 'image-based',
    quality: 0.4,
    scale: 1.2,
    dpi: 96,
    maxWidth: 1400,
    maxHeight: 1400,
    aggressiveCompression: true,
    description: 'Converts all pages to compressed images. Maximum compression.',
    bestFor: 'Scanned documents, image-heavy PDFs, photos',
  },
  'custom': {
    mode: 'images-in-place',
    quality: 0.5,
    scale: 1.5,
    dpi: 150,
    maxWidth: 1920,
    maxHeight: 1080,
    aggressiveCompression: false,
    description: 'Manually configure all compression settings.',
    bestFor: 'Advanced users who want full control',
  },
};

interface PdfCompressorProps {
  /** API endpoint for uploading the compressed PDF */
  uploadEndpoint?: string;
  /** Default JPEG quality (0.0 to 1.0) */
  defaultQuality?: number;
  /** Default scale factor for rendering */
  defaultScale?: number;
  /** Default max width for in-place image compression */
  defaultMaxWidth?: number;
  /** Default max height for in-place image compression */
  defaultMaxHeight?: number;
  /** API endpoint for server-side compression */
  apiCompressionEndpoint?: string;
  /** Use async API compression for large files */
  useAsyncApiCompression?: boolean;
}

export const PdfCompressor: React.FC<PdfCompressorProps> = ({
  uploadEndpoint = '/api/uploadPDF',
  apiCompressionEndpoint = '/api/compress-pdf',
  useAsyncApiCompression = false,
}) => {
  const [originalSize, setOriginalSize] = useState<number>(0);
  const [compressedSize, setCompressedSize] = useState<number>(0);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<boolean>(false);
  
  // Preset system
  const [preset, setPreset] = useState<CompressionPreset>('mixed-content');
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  
  // Compression settings (initialized from preset)
  const [quality, setQuality] = useState<number>(PRESETS['mixed-content'].quality);
  const [scale, setScale] = useState<number>(PRESETS['mixed-content'].scale);
  const [maxWidth, setMaxWidth] = useState<number>(PRESETS['mixed-content'].maxWidth);
  const [maxHeight, setMaxHeight] = useState<number>(PRESETS['mixed-content'].maxHeight);
  const [dpi, setDpi] = useState<number>(PRESETS['mixed-content'].dpi);
  const [mode, setMode] = useState<CompressionMode>(PRESETS['mixed-content'].mode);
  const [aggressiveCompression, setAggressiveCompression] = useState<boolean>(PRESETS['mixed-content'].aggressiveCompression);

  // QPDF-specific settings
  const [qpdfSettings, setQpdfSettings] = useState<QpdfOptimizeSettings>(DEFAULT_QPDF_SETTINGS);
  const [qpdfStatus, setQpdfStatus] = useState<string>('');

  // Hybrid-specific settings
  const [hybridSettings, setHybridSettings] = useState<HybridCompressionSettings>(DEFAULT_HYBRID_SETTINGS);
  const [hybridStatus, setHybridStatus] = useState<string>('');
  const [hybridProgress, setHybridProgress] = useState<number>(0);

  // API compression states
  const [apiProgress, setApiProgress] = useState<number>(0);
  const [apiStatus, setApiStatus] = useState<'idle' | 'uploading' | 'processing' | 'completed' | 'failed'>('idle');
  const [apiError, setApiError] = useState<string | null>(null);

  // Apply preset when changed
  const applyPreset = (presetName: CompressionPreset) => {
    setPreset(presetName);
    if (presetName !== 'custom') {
      const config = PRESETS[presetName];
      setMode(config.mode);
      setQuality(config.quality);
      setScale(config.scale);
      setDpi(config.dpi);
      setMaxWidth(config.maxWidth);
      setMaxHeight(config.maxHeight);
      setAggressiveCompression(config.aggressiveCompression);
      
      // Apply QPDF settings if present
      if (config.qpdfSettings) {
        setQpdfSettings(config.qpdfSettings);
      }
      
      // Apply Hybrid settings if present
      if (config.hybridSettings) {
        setHybridSettings(config.hybridSettings);
      }
    }
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const compressedPdfRef = useRef<Blob | null>(null);
  const originalFileNameRef = useRef<string>('');
  const progressIntervalRef = useRef<number | null>(null);

  // Cleanup interval on unmount
  useEffect(() => {
    return () => {
      if (progressIntervalRef.current) {
        window.clearInterval(progressIntervalRef.current);
      }
    };
  }, []);

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    // Validate file type
    if (file.type !== 'application/pdf') {
      setError('Please select a PDF file');
      return;
    }

    // Reset state
    setError(null);
    setDownloadUrl(null);
    setUploaded(false);
    setCompressedSize(0);
    originalFileNameRef.current = file.name;

    // Set original file size
    setOriginalSize(file.size);

    // Read and compress the PDF
    setIsProcessing(true);

    try {
      const arrayBuffer = await file.arrayBuffer();
      // Create a copy to avoid detached ArrayBuffer issues
      const arrayBufferCopy = arrayBuffer.slice(0);

      // Compress the PDF based on selected mode
      let compressedPdfBytes: Uint8Array;

      // API compression options declared outside switch
      const apiOptions: ApiCompressionOptions = {
        endpoint: apiCompressionEndpoint,
        method: 'images-in-place',
        quality,
        maxWidth,
        maxHeight,
      };

      switch (mode) {
        case 'pdf-lib-only':
          compressedPdfBytes = await compressPdfWithPdfLibOnly(arrayBufferCopy);
          break;

        case 'image-based':
          compressedPdfBytes = await compressPdfToImages(arrayBufferCopy, {
            quality,
            scale,
          });
          break;

        case 'images-in-place':
          compressedPdfBytes = await compressPdfImagesInPlace(arrayBufferCopy, {
            quality,
            maxWidth,
            maxHeight,
            dpi,
            aggressiveCompression,
          });
          break;

        case 'api-based':
          // Use API for compression
          if (useAsyncApiCompression) {
            // Async compression
            setApiStatus('uploading');
            setApiProgress(0);
            setApiError(null);

            const jobId = await uploadPdfForCompression(file, apiOptions);
            setApiStatus('processing');

            // Poll for progress
            let resultUrl: string | undefined;
            progressIntervalRef.current = window.setInterval(async () => {
              try {
                const status = await checkCompressionStatus(jobId, '/api/compress-status');

                setApiProgress(status.progress || 0);

                if (status.status === 'completed') {
                  setApiStatus('completed');
                  if (progressIntervalRef.current) {
                    clearInterval(progressIntervalRef.current);
                  }

                  // Store result URL for later use
                  if (status.resultUrl) {
                    resultUrl = status.resultUrl;
                  }
                } else if (status.status === 'failed') {
                  throw new Error(status.error || 'Compression failed on server');
                }
              } catch (err) {
                setApiStatus('failed');
                setApiError(err instanceof Error ? err.message : 'Unknown error');
                if (progressIntervalRef.current) {
                  clearInterval(progressIntervalRef.current);
                }
                throw err;
              }
            }, 2000);

            // Wait for completion
            await new Promise<void>((resolve, reject) => {
              const checkStatus = () => {
                if (apiStatus === 'completed') {
                  resolve();
                } else if (apiStatus === 'failed') {
                  reject(new Error(apiError || 'Unknown error'));
                } else {
                  setTimeout(checkStatus, 100);
                }
              };
              checkStatus();
            });

            // Download the result after completion
            if (resultUrl) {
              const response = await fetch(resultUrl);
              const blob = await response.blob();
              const arrayBuffer = await blob.arrayBuffer();
              compressedPdfBytes = new Uint8Array(arrayBuffer);
            } else {
              throw new Error('No result URL received from API');
            }
          } else {
            // Sync compression
            setApiStatus('uploading');
            compressedPdfBytes = await compressPdfViaApi(arrayBuffer, apiOptions);
            setApiStatus('completed');
          }
          break;

        case 'hybrid-image-only':
          // Hybrid mode: Extract and recompress images, preserve text/vectors
          setHybridStatus('starting');
          setHybridProgress(0);
          try {
            const hybridResult = await compressHybridImageOnly(
              arrayBufferCopy,
              {
                ...hybridSettings,
                onProgress: (stage, progress, message) => {
                  setHybridStatus(message);
                  setHybridProgress(progress);
                  console.log(`[Hybrid] ${stage}: ${progress.toFixed(0)}% - ${message}`);
                },
              }
            );
            compressedPdfBytes = hybridResult.bytes;
            
            // Log stats
            console.log('[Hybrid] Compression stats:', hybridResult.stats);
            if (hybridResult.warnings.length > 0) {
              console.warn('[Hybrid] Warnings:', hybridResult.warnings);
            }
          } catch (hybridErr) {
            setHybridStatus('failed');
            throw hybridErr;
          }
          setHybridStatus('completed');
          break;

        case 'qpdf-optimize':
          // Use QPDF WASM for optimization (preserves text, compresses images)
          setQpdfStatus('loading');
          try {
            const qpdfResult = await runQpdfOptimize(
              new Uint8Array(arrayBufferCopy),
              qpdfSettings,
              setQpdfStatus
            );
            compressedPdfBytes = qpdfResult.bytes;
          } catch (qpdfErr) {
            setQpdfStatus('failed');
            throw qpdfErr;
          }
          setQpdfStatus('completed');
          break;

        default:
          throw new Error('Unknown compression mode');
      }

      // Create blob from compressed data
      const compressedBlob = new Blob([new Uint8Array(compressedPdfBytes)], {
        type: 'application/pdf',
      });

      // Debug logging
      console.log('PDF compression complete. Uint8Array length:', compressedPdfBytes.length);
      console.log('Blob size:', compressedBlob.size);

      compressedPdfRef.current = compressedBlob;
      setCompressedSize(compressedBlob.size);

      // Create download URL
      // Small delay to ensure blob is fully created
      setTimeout(() => {
        const url = URL.createObjectURL(compressedBlob);
        setDownloadUrl(url);
        console.log('Download URL created:', url);
      }, 100);

    } catch (err) {
      setError(err instanceof Error ? err.message : 'Compression failed');
      console.error('Compression error:', err);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDownload = () => {
    if (!downloadUrl || !compressedPdfRef.current) return;

    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = `compressed-${originalFileNameRef.current}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleUpload = async () => {
    if (!compressedPdfRef.current) return;

    setIsProcessing(true);
    setError(null);

    try {
      const formData = new FormData();
      const fileName = `compressed-${originalFileNameRef.current}`;
      formData.append('file', compressedPdfRef.current, fileName);

      const response = await fetch(uploadEndpoint, {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        throw new Error(`Upload failed: ${response.statusText}`);
      }

      setUploaded(true);

      // Optional: Handle server response
      const result = await response.json();
      console.log('Upload successful:', result);

    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
      console.error('Upload error:', err);
    } finally {
      setIsProcessing(false);
    }
  };

  const reduction = calculateReduction(originalSize, compressedSize);

  return (
    <div className="pdf-compressor" style={{ maxWidth: '700px', margin: '0 auto', padding: '20px' }}>
      <h1 style={{ textAlign: 'center', marginBottom: '30px' }}>PDF Compressor</h1>

      {/* File Input */}
      <div style={{ marginBottom: '20px' }}>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf"
          onChange={handleFileSelect}
          disabled={isProcessing}
          style={{
            width: '100%',
            padding: '10px',
            border: '2px dashed #ccc',
            borderRadius: '5px',
            fontSize: '16px',
            cursor: 'pointer',
          }}
        />
      </div>

      {/* Preset Selection */}
      <div style={{ marginBottom: '20px' }}>
        <label style={{ display: 'block', marginBottom: '10px', fontWeight: 'bold' }}>
          📄 What type of PDF are you compressing?
        </label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Text Document Preset */}
          <label 
            style={{ 
              cursor: 'pointer', 
              padding: '12px', 
              border: preset === 'text-document' ? '2px solid #1976d2' : '2px solid #e0e0e0',
              borderRadius: '8px',
              backgroundColor: preset === 'text-document' ? '#e3f2fd' : '#fff',
              transition: 'all 0.2s',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <input
                type="radio"
                name="preset"
                value="text-document"
                checked={preset === 'text-document'}
                onChange={() => applyPreset('text-document')}
                disabled={isProcessing}
              />
              <div>
                <strong>📝 Text Document</strong>
                <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>
                  {PRESETS['text-document'].bestFor}
                </div>
              </div>
            </div>
          </label>

          {/* Mixed Content Preset */}
          <label 
            style={{ 
              cursor: 'pointer', 
              padding: '12px', 
              border: preset === 'mixed-content' ? '2px solid #1976d2' : '2px solid #e0e0e0',
              borderRadius: '8px',
              backgroundColor: preset === 'mixed-content' ? '#e3f2fd' : '#fff',
              transition: 'all 0.2s',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <input
                type="radio"
                name="preset"
                value="mixed-content"
                checked={preset === 'mixed-content'}
                onChange={() => applyPreset('mixed-content')}
                disabled={isProcessing}
              />
              <div>
                <strong>📊 Mixed Content</strong>
                <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>
                  {PRESETS['mixed-content'].bestFor}
                </div>
              </div>
            </div>
          </label>

          {/* Scanned Document Preset */}
          <label 
            style={{ 
              cursor: 'pointer', 
              padding: '12px', 
              border: preset === 'scanned-document' ? '2px solid #1976d2' : '2px solid #e0e0e0',
              borderRadius: '8px',
              backgroundColor: preset === 'scanned-document' ? '#e3f2fd' : '#fff',
              transition: 'all 0.2s',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <input
                type="radio"
                name="preset"
                value="scanned-document"
                checked={preset === 'scanned-document'}
                onChange={() => applyPreset('scanned-document')}
                disabled={isProcessing}
              />
              <div>
                <strong>🖼️ Scanned / Image-heavy</strong>
                <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>
                  {PRESETS['scanned-document'].bestFor}
                </div>
              </div>
            </div>
          </label>

          {/* Hybrid Preserve Text Preset */}
          <label 
            style={{ 
              cursor: 'pointer', 
              padding: '12px', 
              border: preset === 'hybrid-preserve-text' ? '2px solid #1976d2' : '2px solid #e0e0e0',
              borderRadius: '8px',
              backgroundColor: preset === 'hybrid-preserve-text' ? '#e3f2fd' : '#fff',
              transition: 'all 0.2s',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <input
                type="radio"
                name="preset"
                value="hybrid-preserve-text"
                checked={preset === 'hybrid-preserve-text'}
                onChange={() => applyPreset('hybrid-preserve-text')}
                disabled={isProcessing}
              />
              <div>
                <strong>🖼️✨ Hybrid (Best for Photos + Text)</strong>
                <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>
                  {PRESETS['hybrid-preserve-text'].bestFor}
                </div>
              </div>
            </div>
          </label>

          {/* QPDF Preserve Text Preset */}
          <label 
            style={{ 
              cursor: 'pointer', 
              padding: '12px', 
              border: preset === 'qpdf-preserve-text' ? '2px solid #1976d2' : '2px solid #e0e0e0',
              borderRadius: '8px',
              backgroundColor: preset === 'qpdf-preserve-text' ? '#e3f2fd' : '#fff',
              transition: 'all 0.2s',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <input
                type="radio"
                name="preset"
                value="qpdf-preserve-text"
                checked={preset === 'qpdf-preserve-text'}
                onChange={() => applyPreset('qpdf-preserve-text')}
                disabled={isProcessing}
              />
              <div>
                <strong>🔤 QPDF Optimize (Preserve Text)</strong>
                <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>
                  {PRESETS['qpdf-preserve-text'].bestFor}
                </div>
              </div>
            </div>
          </label>

          {/* Custom Preset */}
          <label 
            style={{ 
              cursor: 'pointer', 
              padding: '12px', 
              border: preset === 'custom' ? '2px solid #1976d2' : '2px solid #e0e0e0',
              borderRadius: '8px',
              backgroundColor: preset === 'custom' ? '#e3f2fd' : '#fff',
              transition: 'all 0.2s',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <input
                type="radio"
                name="preset"
                value="custom"
                checked={preset === 'custom'}
                onChange={() => applyPreset('custom')}
                disabled={isProcessing}
              />
              <div>
                <strong>⚙️ Custom Settings</strong>
                <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>
                  {PRESETS['custom'].bestFor}
                </div>
              </div>
            </div>
          </label>
        </div>
      </div>

      {/* Preset Description */}
      <div style={{
        backgroundColor: '#f0f0f0',
        padding: '12px',
        borderRadius: '5px',
        marginBottom: '20px',
        fontSize: '14px',
        lineHeight: '1.5',
      }}>
        <div>
          <strong>How it works:</strong> {PRESETS[preset].description}
        </div>
        {preset !== 'text-document' && (
          <div style={{ marginTop: '8px', fontSize: '12px', color: '#666' }}>
            ⚠️ Note: Pages with images will be converted to JPEG. Text on those pages may not be selectable.
          </div>
        )}
      </div>

      {/* Advanced Settings Toggle */}
      <div style={{ marginBottom: '20px' }}>
        <button
          onClick={() => setShowAdvanced(!showAdvanced)}
          style={{
            background: 'none',
            border: 'none',
            color: '#1976d2',
            cursor: 'pointer',
            fontSize: '14px',
            padding: '5px 0',
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
          }}
        >
          {showAdvanced ? '▼' : '▶'} Advanced Settings
        </button>
      </div>

      {/* Advanced Settings (collapsible) */}
      {showAdvanced && (
        <div style={{ 
          backgroundColor: '#fafafa', 
          padding: '15px', 
          borderRadius: '8px',
          marginBottom: '20px',
          border: '1px solid #e0e0e0',
        }}>
          <h4 style={{ marginBottom: '15px', fontSize: '14px', color: '#333' }}>
            ⚙️ Advanced Settings (Preset: {preset})
          </h4>

          {/* Mode Selection */}
          <div style={{ marginBottom: '15px' }}>
            <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold', fontSize: '13px' }}>
              Compression Mode:
            </label>
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value as CompressionMode);
                setPreset('custom');
              }}
              disabled={isProcessing}
              style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid #ccc' }}
            >
              <option value="pdf-lib-only">Structure Optimization (preserves text)</option>
              <option value="images-in-place">Smart Compression (per-page)</option>
              <option value="hybrid-image-only">Hybrid Image-Only (best text preservation)</option>
              <option value="image-based">Full Page Images (maximum compression)</option>
              <option value="qpdf-optimize">QPDF Optimize (structural only)</option>
            </select>
          </div>

          {/* Quality control */}
          {(mode === 'image-based' || mode === 'images-in-place') && (
            <div style={{ marginBottom: '15px' }}>
              <label htmlFor="quality" style={{ display: 'block', marginBottom: '5px', fontSize: '13px' }}>
                Quality: {quality.toFixed(2)}
              </label>
              <input
                id="quality"
                type="range"
                min="0.2"
                max="0.9"
                step="0.05"
                value={quality}
                onChange={(e) => {
                  setQuality(parseFloat(e.target.value));
                  setPreset('custom');
                }}
                disabled={isProcessing}
                style={{ width: '100%' }}
              />
              <div style={{ fontSize: '11px', color: '#666', marginTop: '3px' }}>
                Lower = smaller file, lower quality. Recommended: 0.4-0.6
              </div>
            </div>
          )}

          {/* DPI control */}
          {(mode === 'image-based' || mode === 'images-in-place') && (
            <div style={{ marginBottom: '15px' }}>
              <label htmlFor="dpi" style={{ display: 'block', marginBottom: '5px', fontSize: '13px' }}>
                Render DPI: {dpi}
              </label>
              <input
                id="dpi"
                type="range"
                min="72"
                max="200"
                step="12"
                value={dpi}
                onChange={(e) => {
                  setDpi(parseInt(e.target.value));
                  setPreset('custom');
                }}
                disabled={isProcessing}
                style={{ width: '100%' }}
              />
              <div style={{ fontSize: '11px', color: '#666', marginTop: '3px' }}>
                Lower = smaller file. 72-96 for web, 120-150 for general use
              </div>
            </div>
          )}

          {/* Scale control (image-based only) */}
          {mode === 'image-based' && (
            <div style={{ marginBottom: '15px' }}>
              <label htmlFor="scale" style={{ display: 'block', marginBottom: '5px', fontSize: '13px' }}>
                Scale: {scale.toFixed(1)}
              </label>
              <input
                id="scale"
                type="range"
                min="0.5"
                max="2"
                step="0.1"
                value={scale}
                onChange={(e) => {
                  setScale(parseFloat(e.target.value));
                  setPreset('custom');
                }}
                disabled={isProcessing}
                style={{ width: '100%' }}
              />
              <div style={{ fontSize: '11px', color: '#666', marginTop: '3px' }}>
                Scale factor for page rendering
              </div>
            </div>
          )}

          {/* Max dimensions (images-in-place only) */}
          {mode === 'images-in-place' && (
            <>
              <div style={{ marginBottom: '15px' }}>
                <label htmlFor="maxWidth" style={{ display: 'block', marginBottom: '5px', fontSize: '13px' }}>
                  Max Width: {maxWidth}px
                </label>
                <input
                  id="maxWidth"
                  type="range"
                  min="800"
                  max="2400"
                  step="100"
                  value={maxWidth}
                  onChange={(e) => {
                    setMaxWidth(parseInt(e.target.value));
                    setPreset('custom');
                  }}
                  disabled={isProcessing}
                  style={{ width: '100%' }}
                />
              </div>

              <div style={{ marginBottom: '15px' }}>
                <label htmlFor="maxHeight" style={{ display: 'block', marginBottom: '5px', fontSize: '13px' }}>
                  Max Height: {maxHeight}px
                </label>
                <input
                  id="maxHeight"
                  type="range"
                  min="600"
                  max="2400"
                  step="100"
                  value={maxHeight}
                  onChange={(e) => {
                    setMaxHeight(parseInt(e.target.value));
                    setPreset('custom');
                  }}
                  disabled={isProcessing}
                  style={{ width: '100%' }}
                />
              </div>
            </>
          )}

          {/* Aggressive compression checkbox */}
          {mode === 'images-in-place' && (
            <div style={{ marginBottom: '10px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px' }}>
                <input
                  type="checkbox"
                  checked={aggressiveCompression}
                  onChange={(e) => {
                    setAggressiveCompression(e.target.checked);
                    setPreset('custom');
                  }}
                  disabled={isProcessing}
                />
                Force compress all pages (including text-only)
              </label>
              <div style={{ fontSize: '11px', color: '#888', marginTop: '3px', marginLeft: '24px' }}>
                ⚠️ Text will become non-selectable
              </div>
            </div>
          )}

          {/* Hybrid Image-Only Settings */}
          {mode === 'hybrid-image-only' && (
            <>
              <div style={{ marginBottom: '15px' }}>
                <label htmlFor="hybridJpegQuality" style={{ display: 'block', marginBottom: '5px', fontSize: '13px' }}>
                  JPEG Quality: {hybridSettings.jpegQuality}
                </label>
                <input
                  id="hybridJpegQuality"
                  type="range"
                  min="30"
                  max="95"
                  step="5"
                  value={hybridSettings.jpegQuality}
                  onChange={(e) => {
                    setHybridSettings(prev => ({ ...prev, jpegQuality: parseInt(e.target.value) }));
                    setPreset('custom');
                  }}
                  disabled={isProcessing}
                  style={{ width: '100%' }}
                />
                <div style={{ fontSize: '11px', color: '#666', marginTop: '3px' }}>
                  Lower = smaller file. Recommended: 65-80 for photos
                </div>
              </div>

              <div style={{ marginBottom: '15px' }}>
                <label htmlFor="hybridMaxWidth" style={{ display: 'block', marginBottom: '5px', fontSize: '13px' }}>
                  Max Image Width: {hybridSettings.maxWidth}px
                </label>
                <input
                  id="hybridMaxWidth"
                  type="range"
                  min="800"
                  max="3840"
                  step="160"
                  value={hybridSettings.maxWidth}
                  onChange={(e) => {
                    setHybridSettings(prev => ({ ...prev, maxWidth: parseInt(e.target.value) }));
                    setPreset('custom');
                  }}
                  disabled={isProcessing}
                  style={{ width: '100%' }}
                />
              </div>

              <div style={{ marginBottom: '15px' }}>
                <label htmlFor="hybridMaxHeight" style={{ display: 'block', marginBottom: '5px', fontSize: '13px' }}>
                  Max Image Height: {hybridSettings.maxHeight}px
                </label>
                <input
                  id="hybridMaxHeight"
                  type="range"
                  min="800"
                  max="3840"
                  step="160"
                  value={hybridSettings.maxHeight}
                  onChange={(e) => {
                    setHybridSettings(prev => ({ ...prev, maxHeight: parseInt(e.target.value) }));
                    setPreset('custom');
                  }}
                  disabled={isProcessing}
                  style={{ width: '100%' }}
                />
              </div>

              <div style={{ marginBottom: '10px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px' }}>
                  <input
                    type="checkbox"
                    checked={hybridSettings.runQpdfOptimization}
                    onChange={(e) => {
                      setHybridSettings(prev => ({ ...prev, runQpdfOptimization: e.target.checked }));
                      setPreset('custom');
                    }}
                    disabled={isProcessing}
                  />
                  Run QPDF structural optimization after
                </label>
                <div style={{ fontSize: '11px', color: '#888', marginTop: '3px', marginLeft: '24px' }}>
                  Optimizes PDF structure (object streams, flate recompression)
                </div>
              </div>

              {/* Hybrid Progress */}
              {hybridStatus && hybridStatus !== 'idle' && (
                <div style={{ 
                  marginTop: '10px', 
                  padding: '8px', 
                  backgroundColor: hybridStatus === 'failed' ? '#ffebee' : '#e8f5e9',
                  borderRadius: '4px',
                  fontSize: '12px'
                }}>
                  <div style={{ marginBottom: '5px' }}>
                    Status: <strong>{hybridStatus}</strong>
                  </div>
                  {hybridProgress > 0 && (
                    <div style={{ 
                      height: '6px', 
                      backgroundColor: '#c8e6c9', 
                      borderRadius: '3px',
                      overflow: 'hidden'
                    }}>
                      <div style={{ 
                        width: `${hybridProgress}%`, 
                        height: '100%', 
                        backgroundColor: '#4caf50',
                        transition: 'width 0.3s'
                      }} />
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* QPDF Optimize Settings */}
          {mode === 'qpdf-optimize' && (
            <>
              <div style={{ marginBottom: '15px' }}>
                <label htmlFor="qpdfJpegQuality" style={{ display: 'block', marginBottom: '5px', fontSize: '13px' }}>
                  JPEG Quality: {qpdfSettings.jpegQuality}
                </label>
                <input
                  id="qpdfJpegQuality"
                  type="range"
                  min="20"
                  max="95"
                  step="5"
                  value={qpdfSettings.jpegQuality}
                  onChange={(e) => {
                    setQpdfSettings(prev => ({ ...prev, jpegQuality: parseInt(e.target.value) }));
                    setPreset('custom');
                  }}
                  disabled={isProcessing}
                  style={{ width: '100%' }}
                />
                <div style={{ fontSize: '11px', color: '#666', marginTop: '3px' }}>
                  Lower = smaller file. Recommended: 60-80
                </div>
              </div>

              <div style={{ marginBottom: '10px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px' }}>
                  <input
                    type="checkbox"
                    checked={qpdfSettings.optimizeImages}
                    onChange={(e) => {
                      setQpdfSettings(prev => ({ ...prev, optimizeImages: e.target.checked }));
                      setPreset('custom');
                    }}
                    disabled={isProcessing}
                  />
                  Optimize embedded images
                </label>
              </div>

              <div style={{ marginBottom: '10px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px' }}>
                  <input
                    type="checkbox"
                    checked={qpdfSettings.recompressFlate}
                    onChange={(e) => {
                      setQpdfSettings(prev => ({ ...prev, recompressFlate: e.target.checked }));
                      setPreset('custom');
                    }}
                    disabled={isProcessing}
                  />
                  Recompress streams (Flate compression)
                </label>
              </div>

              <div style={{ marginBottom: '10px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px' }}>
                  <input
                    type="checkbox"
                    checked={qpdfSettings.objectStreams}
                    onChange={(e) => {
                      setQpdfSettings(prev => ({ ...prev, objectStreams: e.target.checked }));
                      setPreset('custom');
                    }}
                    disabled={isProcessing}
                  />
                  Use object streams (better compression)
                </label>
              </div>

              <div style={{ marginBottom: '10px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px' }}>
                  <input
                    type="checkbox"
                    checked={qpdfSettings.linearize}
                    onChange={(e) => {
                      setQpdfSettings(prev => ({ ...prev, linearize: e.target.checked }));
                      setPreset('custom');
                    }}
                    disabled={isProcessing}
                  />
                  Linearize (web-optimized, fast first page)
                </label>
              </div>

              {/* QPDF Status */}
              {qpdfStatus !== 'idle' && (
                <div style={{ 
                  marginTop: '10px', 
                  padding: '8px', 
                  backgroundColor: qpdfStatus === 'failed' ? '#ffebee' : '#e8f5e9',
                  borderRadius: '4px',
                  fontSize: '12px'
                }}>
                  QPDF Status: <strong>{qpdfStatus}</strong>
                  {qpdfStatus === 'loading' && ' (Loading QPDF WASM module...)'}
                  {qpdfStatus === 'processing' && ' (Optimizing PDF...)'}
                  {qpdfStatus === 'completed' && ' ✓'}
                  {qpdfStatus === 'failed' && ' ✗'}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Status Display */}
      {originalSize > 0 && (
        <div style={{
          backgroundColor: '#f5f5f5',
          padding: '15px',
          borderRadius: '5px',
          marginBottom: '20px',
        }}>
          <p><strong>Original size:</strong> {formatBytes(originalSize)}</p>

          {mode === 'api-based' && apiStatus !== 'idle' ? (
            <>
              <p>
                Status: <strong>{apiStatus}</strong>
                {apiStatus === 'uploading' && ' (Uploading to server...)'}
                {apiStatus === 'processing' && ' (Server processing...)'}
                {apiStatus === 'completed' && ' (Compression complete)'}
                {apiStatus === 'failed' && ' (Failed)'}
              </p>
              {apiProgress > 0 && apiStatus === 'processing' && (
                <div style={{ marginTop: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div style={{ flex: 1, height: '20px', backgroundColor: '#e0e0e0', borderRadius: '10px', overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${apiProgress}%`,
                          height: '100%',
                          backgroundColor: '#4caf50',
                          transition: 'width 0.3s ease'
                        }}
                      />
                    </div>
                    <span>{apiProgress}%</span>
                  </div>
                </div>
              )}
              {apiError && (
                <p style={{ color: '#c62828', marginTop: '10px' }}>
                  Error: {apiError}
                </p>
              )}
            </>
          ) : isProcessing ? (
            <p>
              Compressing in browser...
              {mode === 'pdf-lib-only' && ' (Optimizing structure)'}
              {mode === 'images-in-place' && ' (Processing embedded images)'}
              {mode === 'image-based' && ' (Converting pages to images)'}
              {mode === 'api-based' && ' (Sending to server...)'}
            </p>
          ) : compressedSize > 0 ? (
            <>
              <p><strong>Compressed size:</strong> {formatBytes(compressedSize)}</p>
              <p><strong>Reduction:</strong> {reduction}%</p>
            </>
          ) : null}
        </div>
      )}

      {/* Error Display */}
      {error && (
        <div style={{
          backgroundColor: '#ffebee',
          color: '#c62828',
          padding: '15px',
          borderRadius: '5px',
          marginBottom: '20px',
        }}>
          {error}
        </div>
      )}

      {/* Success Message */}
      {uploaded && (
        <div style={{
          backgroundColor: '#e8f5e9',
          color: '#2e7d32',
          padding: '15px',
          borderRadius: '5px',
          marginBottom: '20px',
        }}>
          PDF uploaded successfully!
        </div>
      )}

      {/* Action Buttons */}
      {compressedSize > 0 && !isProcessing && (
        <div style={{ display: 'flex', gap: '10px' }}>
          <button
            onClick={handleDownload}
            style={{
              flex: 1,
              padding: '12px',
              backgroundColor: '#1976d2',
              color: 'white',
              border: 'none',
              borderRadius: '5px',
              fontSize: '16px',
              cursor: 'pointer',
            }}
          >
            Download Compressed PDF
          </button>

          <button
            onClick={handleUpload}
            style={{
              flex: 1,
              padding: '12px',
              backgroundColor: '#388e3c',
              color: 'white',
              border: 'none',
              borderRadius: '5px',
              fontSize: '16px',
              cursor: 'pointer',
            }}
          >
            Upload to Server
          </button>
        </div>
      )}
    </div>
  );
};

export default PdfCompressor;