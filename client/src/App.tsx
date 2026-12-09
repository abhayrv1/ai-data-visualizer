import { Sidebar } from './components/Sidebar'
import './App.css'

function App() {
  return (
    <div className="app">
      <Sidebar />
      <main className="main">
        <div className="main__inner">
          <header className="intro">
            <h1>Ask your database a question</h1>
            <p>Plain English in, a chart out. Every query is read-only.</p>
          </header>
        </div>
      </main>
    </div>
  )
}

export default App
