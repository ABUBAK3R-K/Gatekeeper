import { createRoot } from 'react-dom/client'
import { Action, Resource } from './ui'
import { mutate } from './api'
import { Projects, Routes, type Project } from './projects'
import { Overview, Logs } from './analytics'
import { Upstreams } from './upstreams'
import { Keys } from './keys'
import { Policies } from './policies'
import { Playground } from './playground'
import './style.css'

function Console({csrf}: {csrf: string}) {
  const [, area, id, view, extra] = location.pathname.split('/')
  const projectPage = area === 'app' && !!id && id !== 'projects'
  const base = '/app/' + encodeURIComponent(id ?? '') + '/'
  const sections = {overview: 'Overview', routes: 'Routes', upstreams: 'Upstreams', keys: 'API keys', policies: 'Policies', playground: 'Playground', logs: 'Logs'}
  const valid = area === 'app' && !extra && (projectPage ? Object.hasOwn(sections, view ?? '') : !view)
  return <div className="shell"><aside><a className="brand" href="/app">Gatekeeper</a><nav aria-label="Console"><a href="/app/projects">Projects</a>
    {projectPage && Object.entries(sections).map(([path,label]) => <a key={path} href={base + path} aria-current={view === path ? 'page' : undefined}>{label}</a>)}</nav></aside>
    <div><header><span>Management console</span><Action label="Sign out" run={async () => { await mutate('/auth/logout','POST',csrf); location.replace('/login') }}/></header>
    <main>{!valid ? <h1>Page unavailable</h1> : projectPage ? <Resource<Project> path={'/api/projects/' + encodeURIComponent(id!)}>{project =>
      <><p className="crumb">{project.slug} / {project.status}</p>{view === 'routes' ? <Routes project={project} csrf={csrf}/> :
        view === 'upstreams' ? <Upstreams project={project} csrf={csrf}/> :
        view === 'keys' ? <Keys project={project} csrf={csrf}/> :
        view === 'policies' ? <Policies project={project} csrf={csrf}/> :
        view === 'playground' ? <Playground project={project} csrf={csrf}/> :
        view === 'logs' ? <Logs base={'/api/projects/' + encodeURIComponent(project.id)}/> :
        <Overview base={'/api/projects/' + encodeURIComponent(project.id)}/>}</>
    }</Resource> : <Projects csrf={csrf}/>}</main></div></div>
}

function App() {
  if (location.pathname === '/' || location.pathname === '/login') return <main className="login"><p className="brand">Gatekeeper</p>
    <h1>Management console</h1><p>Sign in to manage your gateway projects.</p><a className="primary" href="/auth/github">Sign in with GitHub</a></main>
  return <Resource<{csrfToken: string}> path="/api/session">{session => <Console csrf={session.csrfToken}/>}</Resource>
}
createRoot(document.getElementById('root')!).render(<App/>)
