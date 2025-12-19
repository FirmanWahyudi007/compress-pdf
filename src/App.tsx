import PdfCompressor from './components/PdfCompressor'
import './App.css'

function App() {
  return (
    <div className="App">
      <PdfCompressor
        uploadEndpoint="/api/uploadPDF"
        defaultQuality={0.6}
        defaultScale={1.0}
        defaultMaxWidth={1920}
        defaultMaxHeight={1080}
      />
    </div>
  )
}

export default App
