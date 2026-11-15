begin;
insert into auth.users(id) values('00000000-0000-0000-0000-000000000031'),('00000000-0000-0000-0000-000000000032');
insert into public.profiles(id,username) values('00000000-0000-0000-0000-000000000031','media-owner'),('00000000-0000-0000-0000-000000000032','media-reader');
insert into public.profile_posts(id,profile_id,body,visibility,kind,artifact,created_at) values
 ('31000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000031','Carousel','public','text',null,'2026-11-15T12:00:00Z'),
 ('31000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000031','Public photo','public','text',null,'2026-11-15T12:00:00Z'),
 ('31000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000031','Private photo','private','text',null,'2026-11-15T12:00:00Z'),
 ('31000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000031','Follower photo','followers','text',null,'2026-11-15T12:00:00Z'),
 ('31000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000031','Public widget','public','widget','{"kind":"widget","title":"Published","thumbnail":"data:image/png;base64,AA==","versions":[{"code":"PRIVATE_GRID_CODE"}]}','2026-11-15T12:00:00Z'),
 ('31000000-0000-0000-0000-000000000006','00000000-0000-0000-0000-000000000031','Private widget','private','widget','{"title":"PRIVATE_TITLE","thumbnail":"PRIVATE_THUMB"}','2026-11-15T12:00:00Z');
insert into public.profile_post_media(post_id,profile_id,url,storage_path,media_type,position)
select p.id,p.profile_id,'https://example.test/'||p.id,'test/'||p.id,'image',0 from public.profile_posts p where p.kind='text';
insert into public.profile_post_media(post_id,profile_id,url,storage_path,media_type,position) values
 ('31000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000031','https://example.test/second.jpg','test/second','image',1),
 ('31000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000031','https://example.test/clip.mp4','test/clip','video',2);
set local role anon;
select set_config('request.jwt.claim.sub','',true);
do $$ declare first jsonb; second jsonb; widgets jsonb; begin
 assert not has_schema_privilege('anon','private','usage'),'anonymous collection reads must not require exposing the private schema';
 first:=public.profile_content_page('00000000-0000-0000-0000-000000000031','photos',1);
 assert jsonb_array_length(first->'posts')=1;
 assert first->'posts'->0->>'id'='31000000-0000-0000-0000-000000000002';
 second:=public.profile_content_page('00000000-0000-0000-0000-000000000031','photos',1,(first->'next'->>'createdAt')::timestamptz,(first->'next'->>'id')::uuid);
 assert second->'posts'->0->>'id'='31000000-0000-0000-0000-000000000001','equal timestamps must not skip posts';
 assert jsonb_array_length(second->'posts'->0->'media')=3,'mixed carousels keep every attachment and original position';
 assert second->'next'='null'::jsonb;
 assert jsonb_array_length(public.profile_content_page('00000000-0000-0000-0000-000000000031','videos')->'posts')=1;
 widgets:=public.profile_content_page('00000000-0000-0000-0000-000000000031','widgets');
 assert jsonb_array_length(widgets->'posts')=1;
 assert widgets::text not like '%PRIVATE_GRID_CODE%' and widgets::text not like '%PRIVATE_TITLE%' and widgets::text not like '%PRIVATE_THUMB%','grid must expose neither code nor private metadata';
 assert not (widgets->'posts'->0->'artifact' ? 'versions');
 assert jsonb_array_length(public.profile_content_page('00000000-0000-0000-0000-000000000031','bogus')->'posts')=0;
end $$;
reset role;
insert into public.profile_follows(follower_id,following_id) values('00000000-0000-0000-0000-000000000032','00000000-0000-0000-0000-000000000031');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000032',true);
do $$ begin
 assert jsonb_array_length(public.profile_content_page('00000000-0000-0000-0000-000000000031','photos')->'posts')=3,'follower tier follows RLS';
end $$;
reset role;
insert into public.profile_blocks(blocker_id,blocked_id) values('00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000032');
set local role authenticated;
do $$ begin
 assert jsonb_array_length(public.profile_content_page('00000000-0000-0000-0000-000000000031','photos')->'posts')=0,'blocked reader must receive no thumbnails';
 assert jsonb_array_length(public.profile_content_page('00000000-0000-0000-0000-000000000031','widgets')->'posts')=0,'blocked reader must receive no widget titles or counts';
 assert jsonb_array_length(public.profile_content_page('00000000-0000-0000-0000-000000000031','photos',1,null,null,array['31000000-0000-0000-0000-000000000001'::uuid])->'posts')=0,'opening a cached URL must recheck the reverse block';
end $$;
reset role;
delete from public.profile_blocks;
insert into public.profile_blocks(blocker_id,blocked_id) values('00000000-0000-0000-0000-000000000032','00000000-0000-0000-0000-000000000031');
set local role authenticated;
do $$ begin
 assert jsonb_array_length(public.profile_content_page('00000000-0000-0000-0000-000000000031','photos')->'posts')=0,'a block made by the viewer also hides thumbnails';
end $$;
rollback;
