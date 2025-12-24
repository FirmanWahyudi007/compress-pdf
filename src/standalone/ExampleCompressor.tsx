/**
 * Example Component using Standalone PDF Compressor
 * 
 * Copy this to your project as a starting point.
 */

import React from 'react';
import { useStandalonePdfCompressor, type CompressionPreset, formatBytes } from './index';

const presetLabels: Record<CompressionPreset, { label: string; desc: string }> = {
  low: { label: '🟢 Low', desc: 'Best quality, larger file' },
  balanced: { label: '🟡 Balanced', desc: 'Good quality and size' },
  high: { label: '🟠 High', desc: 'Smaller file, good quality' },
  maximum: { label: '🔴 Maximum', desc: 'Smallest file, reduced quality' },
};

export function ExampleCompressor() {
  const [preset, setPreset] = React.useState<CompressionPreset>('balanced');
  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);
  
  const { 
    compress, 
    isCompressing, 
    progress, 
    result, 
    error, 
    reset,
    download,
    getPresetInfo,
  } = useStandalonePdfCompressor();

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setSelectedFile(file);
      reset();
    }
  };

  const handleCompress = async () => {
    if (!selectedFile) return;
    await compress(selectedFile, preset);
  };

  return (
    <div style={{ maxWidth: '500px', margin: '0 auto', padding: '20px', fontFamily: 'system-ui' }}>
      <h2>📄 PDF Compressor</h2>
      
      {/* File Input */}
      <div style={{ marginBottom: '20px' }}>
        <input
          type="file"
          accept=".pdf,application/pdf"
          onChange={handleFileSelect}
          disabled={isCompressing}
          style={{ marginBottom: '10px' }}
        />
        {selectedFile && (
          <p style={{ margin: 0, color: '#666' }}>
            Selected: {selectedFile.name} ({formatBytes(selectedFile.size)})
          </p>
        )}
      </div>

      {/* Preset Selection */}
      <div style={{ marginBottom: '20px' }}>
        <label style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
          Compression Level:
        </label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {(Object.keys(presetLabels) as CompressionPreset[]).map((p) => (
            <label 
              key={p} 
              style={{ 
                display: 'flex', 
                alignItems: 'center', 
                gap: '8px',
                padding: '8px',
                border: preset === p ? '2px solid #007bff' : '1px solid #ddd',
                borderRadius: '4px',
                cursor: 'pointer',
                backgroundColor: preset === p ? '#f0f7ff' : 'white',
              }}
            >
              <input
                type="radio"
                name="preset"
                value={p}
                checked={preset === p}
                onChange={() => setPreset(p)}
                disabled={isCompressing}
              />
              <span style={{ fontWeight: 500 }}>{presetLabels[p].label}</span>
              <span style={{ color: '#666', fontSize: '14px' }}>
                - {presetLabels[p].desc} ({getPresetInfo(p)})
              </span>
            </label>
          ))}
        </div>
      </div>

      {/* Compress Button */}
      <button
        onClick={handleCompress}
        disabled={!selectedFile || isCompressing}
        style={{
          width: '100%',
          padding: '12px 24px',
          fontSize: '16px',
          fontWeight: 'bold',
          backgroundColor: isCompressing ? '#ccc' : '#007bff',
          color: 'white',
          border: 'none',
          borderRadius: '4px',
          cursor: isCompressing ? 'not-allowed' : 'pointer',
          marginBottom: '20px',
        }}
      >
        {isCompressing ? '⏳ Compressing...' : '🚀 Compress PDF'}
      </button>

      {/* Progress */}
      {isCompressing && (
        <div style={{ 
          padding: '15px', 
          backgroundColor: '#f0f7ff', 
          borderRadius: '4px',
          marginBottom: '20px' 
        }}>
          <div style={{ 
            width: '100%', 
            height: '8px', 
            backgroundColor: '#e0e0e0', 
            borderRadius: '4px',
            overflow: 'hidden',
            marginBottom: '10px',
          }}>
            <div 
              style={{ 
                width: `${progress.percent}%`, 
                height: '100%', 
                backgroundColor: '#007bff',
                transition: 'width 0.3s ease',
              }} 
            />
          </div>
          <p style={{ margin: 0, color: '#666', fontSize: '14px' }}>
            {progress.message}
          </p>
        </div>
      )}

      {/* Result */}
      {result && (
        <div style={{ 
          padding: '15px', 
          backgroundColor: '#d4edda', 
          borderRadius: '4px',
          marginBottom: '20px',
        }}>
          <h3 style={{ margin: '0 0 10px 0', color: '#155724' }}>✅ Compression Complete!</h3>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '15px' }}>
            <div>
              <strong>Original:</strong><br />
              {formatBytes(result.originalSize)}
            </div>
            <div>
              <strong>Compressed:</strong><br />
              {formatBytes(result.finalSize)}
            </div>
            <div>
              <strong>Reduction:</strong><br />
              {result.reduction}%
            </div>
            <div>
              <strong>Images:</strong><br />
              {result.stats.imagesCompressed}/{result.stats.totalImages}
            </div>
          </div>
          <button
            onClick={() => download()}
            style={{
              width: '100%',
              padding: '10px 20px',
              fontSize: '14px',
              fontWeight: 'bold',
              backgroundColor: '#28a745',
              color: 'white',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer',
            }}
          >
            ⬇️ Download Compressed PDF
          </button>
        </div>
      )}

      {/* Error */}
      {error && (
        <div style={{ 
          padding: '15px', 
          backgroundColor: '#f8d7da', 
          borderRadius: '4px',
          color: '#721c24',
        }}>
          <strong>❌ Error:</strong> {error}
        </div>
      )}
    </div>
  );
}

export default ExampleCompressor;
