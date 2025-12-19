/**
 * SimplePdfCompressor - Example Component
 * 
 * A minimal example showing how to use useHybridPdfCompressor hook.
 * Copy and adapt this for your own application.
 */

import React, { useRef } from 'react';
import { 
  useHybridPdfCompressor, 
  formatBytes, 
  formatDuration,
  type CompressionPreset 
} from '../hooks/useHybridPdfCompressor';

// Styles (inline for portability - replace with your CSS framework)
const styles = {
  container: {
    maxWidth: '600px',
    margin: '0 auto',
    padding: '24px',
    fontFamily: 'system-ui, -apple-system, sans-serif',
  },
  title: {
    fontSize: '24px',
    fontWeight: 'bold',
    marginBottom: '16px',
  },
  presetGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, 1fr)',
    gap: '12px',
    marginBottom: '20px',
  },
  presetCard: (isSelected: boolean) => ({
    padding: '16px',
    border: `2px solid ${isSelected ? '#3b82f6' : '#e5e7eb'}`,
    borderRadius: '8px',
    cursor: 'pointer',
    backgroundColor: isSelected ? '#eff6ff' : '#fff',
    transition: 'all 0.2s',
  }),
  presetName: {
    fontWeight: '600',
    fontSize: '16px',
  },
  presetDesc: {
    fontSize: '12px',
    color: '#6b7280',
    marginTop: '4px',
  },
  dropzone: (isDragging: boolean) => ({
    border: `2px dashed ${isDragging ? '#3b82f6' : '#d1d5db'}`,
    borderRadius: '12px',
    padding: '40px',
    textAlign: 'center' as const,
    backgroundColor: isDragging ? '#eff6ff' : '#f9fafb',
    cursor: 'pointer',
    transition: 'all 0.2s',
  }),
  fileInput: {
    display: 'none',
  },
  progress: {
    marginTop: '20px',
  },
  progressBar: {
    width: '100%',
    height: '8px',
    backgroundColor: '#e5e7eb',
    borderRadius: '4px',
    overflow: 'hidden',
  },
  progressFill: (percentage: number) => ({
    width: `${percentage}%`,
    height: '100%',
    backgroundColor: '#3b82f6',
    transition: 'width 0.3s',
  }),
  result: {
    marginTop: '20px',
    padding: '16px',
    backgroundColor: '#f0fdf4',
    borderRadius: '8px',
    border: '1px solid #bbf7d0',
  },
  error: {
    marginTop: '20px',
    padding: '16px',
    backgroundColor: '#fef2f2',
    borderRadius: '8px',
    border: '1px solid #fecaca',
    color: '#dc2626',
  },
  button: {
    padding: '12px 24px',
    backgroundColor: '#3b82f6',
    color: 'white',
    border: 'none',
    borderRadius: '8px',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: '500',
    marginTop: '12px',
    marginRight: '8px',
  },
  stats: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, 1fr)',
    gap: '12px',
    marginTop: '12px',
  },
  stat: {
    padding: '8px',
    backgroundColor: 'white',
    borderRadius: '6px',
  },
  statLabel: {
    fontSize: '12px',
    color: '#6b7280',
  },
  statValue: {
    fontSize: '18px',
    fontWeight: '600',
  },
};

export default function SimplePdfCompressor() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedPreset, setSelectedPreset] = React.useState<CompressionPreset>('balanced');
  const [isDragging, setIsDragging] = React.useState(false);

  const {
    compress,
    download,
    reset,
    isCompressing,
    progress,
    result,
    error,
    presets,
  } = useHybridPdfCompressor({
    autoDownload: false,
    filenameSuffix: '_compressed',
  });

  // Handle file selection
  const handleFile = async (file: File) => {
    if (!file) return;
    await compress(file, selectedPreset);
  };

  // Drag and drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file?.type === 'application/pdf') {
      handleFile(file);
    }
  };

  return (
    <div style={styles.container}>
      <h1 style={styles.title}>📄 PDF Compressor</h1>

      {/* Preset Selection */}
      <div style={styles.presetGrid}>
        {(Object.entries(presets) as [CompressionPreset, typeof presets.balanced][]).map(([key, preset]) => (
          <div
            key={key}
            style={styles.presetCard(selectedPreset === key)}
            onClick={() => setSelectedPreset(key)}
          >
            <div style={styles.presetName}>
              {preset.icon} {preset.name}
            </div>
            <div style={styles.presetDesc}>{preset.description}</div>
          </div>
        ))}
      </div>

      {/* File Drop Zone */}
      <div
        style={styles.dropzone(isDragging)}
        onClick={() => fileInputRef.current?.click()}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,application/pdf"
          style={styles.fileInput}
          onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])}
        />
        <p>
          {isCompressing 
            ? '⏳ Compressing...' 
            : '📁 Click or drag PDF file here'}
        </p>
      </div>

      {/* Progress */}
      {isCompressing && (
        <div style={styles.progress}>
          <div style={styles.progressBar}>
            <div style={styles.progressFill(progress.percentage)} />
          </div>
          <p style={{ marginTop: '8px', fontSize: '14px', color: '#6b7280' }}>
            {progress.message} ({formatDuration(progress.elapsedMs)})
          </p>
        </div>
      )}

      {/* Error */}
      {error && (
        <div style={styles.error}>
          <strong>Error:</strong> {error.message}
          <button style={{ ...styles.button, backgroundColor: '#6b7280' }} onClick={reset}>
            Try Again
          </button>
        </div>
      )}

      {/* Result */}
      {result && (
        <div style={styles.result}>
          <div style={{ fontWeight: '600', fontSize: '18px', color: '#16a34a' }}>
            ✅ Compression Complete!
          </div>
          
          <div style={styles.stats}>
            <div style={styles.stat}>
              <div style={styles.statLabel}>Original Size</div>
              <div style={styles.statValue}>{formatBytes(result.originalSize)}</div>
            </div>
            <div style={styles.stat}>
              <div style={styles.statLabel}>Compressed Size</div>
              <div style={styles.statValue}>{formatBytes(result.finalSize)}</div>
            </div>
            <div style={styles.stat}>
              <div style={styles.statLabel}>Reduction</div>
              <div style={{ ...styles.statValue, color: '#16a34a' }}>{result.reduction}%</div>
            </div>
            <div style={styles.stat}>
              <div style={styles.statLabel}>Duration</div>
              <div style={styles.statValue}>{formatDuration(result.durationMs)}</div>
            </div>
          </div>

          <div style={{ marginTop: '12px', fontSize: '12px', color: '#6b7280' }}>
            Images: {result.stats.imagesCompressed}/{result.stats.totalImages} compressed
            {result.stats.imagesFailed > 0 && `, ${result.stats.imagesFailed} failed`}
          </div>

          <div style={{ marginTop: '16px' }}>
            <button style={styles.button} onClick={download}>
              ⬇️ Download
            </button>
            <button 
              style={{ ...styles.button, backgroundColor: '#6b7280' }} 
              onClick={reset}
            >
              🔄 Compress Another
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
