import { Hono } from 'hono'

const origin = new Hono()
origin.get('/products', c => c.json({
  fixture: true,
  products: [{ id: 'demo-1', name: 'Notebook' }],
}))

export default origin
