import {expect,test} from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import {readFileSync} from 'node:fs'

test('a duplicate event cannot increment its UTC hourly metrics twice',()=>{
  const db=new DatabaseSync(':memory:')
  try {
    db.exec(readFileSync(new URL('../migrations/0002_project_routing.sql',import.meta.url),'utf8'))
    db.exec(readFileSync(new URL('../migrations/0008_request_analytics.sql',import.meta.url),'utf8'))
    db.exec(`INSERT INTO users VALUES ('u','1','owner',0);
      INSERT INTO projects VALUES ('p','shop','u','active',0);
      INSERT INTO routes (id,project_id,prefix,method) VALUES ('r','p','/','GET');`)
    const insert=db.prepare(`INSERT INTO request_events VALUES ('p',?,'r',3600001,'trace','GET',?,12,?,'gateway',?)
      ON CONFLICT(project_id,event_id) DO NOTHING`)
    insert.run('first',200,'HIT',0.1)
    insert.run('first',500,'BYPASS',1)
    insert.run('second',429,'BYPASS',1)
    expect(db.prepare('SELECT count(*) n FROM request_events').get().n).toBe(2)
    expect(db.prepare('SELECT * FROM hourly_metrics ORDER BY sampling_class').all()).toMatchObject([
      {hour:3600000,count:1,error_count:1,sum_ms:12,limited_count:1,sampling_class:'error'},
      {hour:3600000,count:1,cache_hits:1,sum_ms:12,sampling_class:'sampled_success'},
    ])
  } finally {db.close()}
})
