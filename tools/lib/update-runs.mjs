/**
 * 자료 갱신 실행 목록. 순서대로 쌓인다. 새 갱신은 맨 뒤에 한 줄을 더한다.
 *   run: 실행 이름(원문 폴더 data/updates/{run}/), until: 마지막으로 넣을 날(진행 중일 수 있는 당일 봉은 빼고 그 전날),
 *   to: 원문을 요청한 끝 날, appendFrom: 덧붙일 원문의 시작일. 없으면 종목마다 저장된 마지막 60봉의 첫날부터 받는다.
 *   additions: 그 실행에서 새로 넣는 종목.
 * 이미 적용한 실행의 값은 바꾸지 않는다. 바꾸면 --check 가 실패한다.
 */
import { ADDITIONS as ADD_2026_11_19 } from './additions-2026-11-19.mjs';

export const RUNS = [
  // 2026-12-22 에 국내 덧붙이기 규칙을 naver-official-close-v2 로 바꿔 이 실행도 다시 계산했다. 새 국내 종목은 2026-08-28 까지만 복구 규칙으로 대조한다.
  { run: '2026-11-19', until: '2026-11-18', to: '2026-11-19', appendFrom: '2026-07-01', recoverTo: '2026-08-28', additions: ADD_2026_11_19 },
  { run: '2026-12-22', until: '2026-12-21', to: '2026-12-22', additions: [] },
];
