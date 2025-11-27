import { useState } from 'react'
import reactLogo from './assets/react.svg'
import viteLogo from '/vite.svg'
import './App.css'
import ChatbotApp from './chatbot_ui'


function App() {
  const [count, setCount] = useState(0)

  return (
    <ChatbotApp/>
  )
}

export default App
