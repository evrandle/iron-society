import { readdir, readFile } from "node:fs/promises";
import pg from "pg";
import { isProductionDeployment } from "./production-config.mjs";
const command=process.argv[2];
if(isProductionDeployment()&&(command==="reset"||command==="seed")){
  throw new Error("Database reset and demo fixtures are unavailable in production.");
}
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
const client=await pool.connect();
try {
  if(command==="reset") {
    const url=new URL(process.env.DATABASE_URL);
    if(process.env.IRON_ALLOW_RESET!=="1" || !["localhost","127.0.0.1","postgres"].includes(url.hostname)) throw new Error("Reset is local only. Set IRON_ALLOW_RESET=1 on the local database.");
    await client.query("drop schema public cascade; create schema public");
  }
  if(command==="migrate"||command==="reset"){
    await client.query("create table if not exists iron_migrations(version text primary key, applied_at timestamptz default now())");
    for(const file of (await readdir(new URL("../db/",import.meta.url))).filter(file=>file.endsWith(".sql")).sort()){
      if((await client.query("select 1 from iron_migrations where version=$1",[file])).rowCount)continue;
      await client.query("begin");
      try {await client.query(await readFile(new URL(`../db/${file}`,import.meta.url),"utf8"));await client.query("insert into iron_migrations(version) values($1)",[file]);await client.query("commit");}
      catch(error){await client.query("rollback");throw error;}
      console.log("Applied",file);
    }
  }
  if(command==="seed"){
    if(process.env.IRON_DEMO!=="1")throw new Error("Fixtures require IRON_DEMO=1.");
    const {seed}=await import("./seed.mjs");
    await client.query("begin");
    try{await seed(client);await client.query("commit");}catch(error){await client.query("rollback");throw error;}
  }
}finally{client.release();await pool.end();}
