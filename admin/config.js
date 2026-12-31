/* 어드민 연결 설정.
   supabaseUrl 과 supabaseKey 가 비어 있으면 이 컴퓨터에서만 열리는 '미리보기'로 동작해요
   (데이터는 이 브라우저 안에만 저장돼요). 둘을 채우면 인터넷에서 로그인해서 쓰는 어드민이 돼요.
   supabaseKey 에는 공개용 키(anon / publishable)만 넣어요. service_role 같은 비밀 키는 절대 넣지 않아요. */
const ADMIN_CONFIG = {
  supabaseUrl: 'https://zrgpgvfjzgwwxdfcsyhu.supabase.co',
  supabaseKey: 'sb_publishable_Ein0HYLmdc29U35bxYztNA_7pdSvi-W',
  githubRepo: 'dodochop/chopssal-site',
  githubBranch: 'main',
};
