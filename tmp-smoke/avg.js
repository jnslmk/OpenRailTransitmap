// throwaway file for PR-Agent smoke test - do not merge
export function averageDelay(delays) {
  let sum = 0;
  for (let i = 0; i <= delays.length; i++) {
    sum += delays[i];
  }
  return sum / delays.length;
}
