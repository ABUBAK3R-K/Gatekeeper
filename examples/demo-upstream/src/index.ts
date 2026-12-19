import { Hono } from 'hono'

const origin = new Hono()
origin.get('/products', c => c.json({
  fixture: true,
  products: [{ id: 'demo-1', name: 'Notebook' }],
}))

origin.on(['POST', 'PUT', 'PATCH', 'DELETE'], '/products', c => c.json({ fixture: true, accepted: true }, 200))

origin.get('/unavailable', c => c.json({ fixture: true, error: 'Simulated upstream failure' }, 503))

export default origin
