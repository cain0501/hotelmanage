-- 第三轮 10：只读性能与策略体检（不得在生产直接执行任何修改）
-- 用途：在获授权的只读会话中收集真实表规模、索引使用、外键配套索引、
-- RLS 身份计算和宽松策略证据。输出只作为优化候选，不自动删索引、不改策略。
-- 本文件只包含查询，不包含 insert/update/delete/ddl；结束时显式回滚。

begin read only;

-- A. 表规模与估算行数：区分数据库耗时、网络返回和前端渲染。
select c.relname as table_name,
       c.reltuples::bigint as estimated_rows,
       pg_size_pretty(pg_total_relation_size(c.oid)) as total_size
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by pg_total_relation_size(c.oid) desc;

-- B. 当前索引与约束定义：先核对主键、唯一约束、外键依赖和写入冲突目标。
select tablename, indexname, indexdef
from pg_indexes
where schemaname = 'public'
order by tablename, indexname;

-- C. 索引使用与体积：idx_scan 低不代表可以删除，需结合真实统计窗口、
-- 写入冲突目标、约束依赖和查询计划判断。
select relname as table_name,
       indexrelname as index_name,
       idx_scan,
       idx_tup_read,
       idx_tup_fetch,
       pg_size_pretty(pg_relation_size(indexrelid)) as index_size
from pg_stat_user_indexes
where schemaname = 'public'
order by idx_scan asc, pg_relation_size(indexrelid) desc;

-- D. 外键约束定义：与 B 的索引列序逐项核对。
select conrelid::regclass::text as table_name,
       conname,
       contype,
       pg_get_constraintdef(oid) as definition
from pg_constraint
where connamespace = 'public'::regnamespace
order by table_name, contype, conname;

-- E. 可能缺少配套索引的外键：只比较引用列是否作为某个有效索引的连续前缀。
-- 该结果仅作候选；是否新增索引必须用同一规模和同一身份做对照测试。
with foreign_keys as (
  select con.conname,
         con.conrelid,
         con.conkey,
         con.conrelid::regclass::text as table_name,
         pg_get_constraintdef(con.oid) as definition
  from pg_constraint con
  where con.contype = 'f' and con.connamespace = 'public'::regnamespace
),
index_columns as (
  select i.indrelid,
         i.indexrelid,
         array(
           select attribute.attnum
           from unnest(i.indkey) with ordinality as attribute(attnum, position)
           order by attribute.position
         ) as columns
  from pg_index i
  where i.indisvalid and i.indisready
)
select fk.table_name, fk.conname, fk.definition
from foreign_keys fk
where not exists (
  select 1
  from index_columns idx
  where idx.indrelid = fk.conrelid
    and idx.columns[1:cardinality(fk.conkey)] = fk.conkey
)
order by fk.table_name, fk.conname;

-- F. 当前 RLS 策略中直接使用 auth.uid() 的位置：用于评估稳定函数封装或
-- 查询重写，不在本脚本中修改策略。
select tablename,
       policyname,
       cmd,
       roles::text as roles,
       qual,
       with_check
from pg_policies
where schemaname = 'public'
  and (
    coalesce(qual, '') like '%auth.uid()%'
    or coalesce(with_check, '') like '%auth.uid()%'
  )
order by tablename, policyname;

-- G. 同一表/命令/角色上的多条宽松策略：确认是否存在可合并或重复的宽松规则。
select tablename,
       cmd,
       roles::text as roles,
       count(*) as policy_count,
       string_agg(policyname, ', ' order by policyname) as policies
from pg_policies
where schemaname = 'public'
group by tablename, cmd, roles
having count(*) > 1
order by policy_count desc, tablename, cmd;

-- H. 可能重复的索引定义：先按表与规范化定义分组，仍应由负责人核对
-- 主键、唯一约束、外键依赖、写入冲突目标（例如 onConflict）后才能决定。
select schemaname,
       tablename,
       regexp_replace(indexdef, '^CREATE (UNIQUE )?INDEX [^ ]+ ON ', 'CREATE \1INDEX ON ') as normalized_definition,
       count(*) as index_count,
       string_agg(indexname, ', ' order by indexname) as index_names
from pg_indexes
where schemaname = 'public'
group by schemaname, tablename, normalized_definition
having count(*) > 1
order by index_count desc, tablename;

rollback;
