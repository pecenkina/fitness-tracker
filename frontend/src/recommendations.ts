import type {Exercise, Workout} from './main';

type Preferences = {
  equipment?: string[];
  difficulty?: Exercise['difficulty'];
};

export function recommend(catalog: Exercise[], history: Workout[], goals: string[], preferences: Preferences = {}) {
  const byId = new Map(catalog.map(exercise => [exercise.id, exercise]));
  const load = new Map<string, number>(catalog.flatMap(exercise => exercise.regions.map(region => [region, 0] as const)));
  const recentLoad = new Map<string, number>();
  const repetitions = new Map<number, number>();
  let sessions = 0;
  const ordered = [...history].filter(workout => workout.status !== 'draft')
    .sort((a,b) => b.workout_date.localeCompare(a.workout_date) || b.id-a.id);
  for (const workout of ordered) {
    let counted = false;
    const seen = new Set<number>();
    for (const move of workout.exercises) {
      const regions = byId.get(move.exercise_id)?.regions;
      if (!regions?.length) continue;
      const sets = move.sets.filter(set => set.completed ?? move.completed ?? true).length;
      if (!sets) continue;
      counted = true;
      seen.add(move.exercise_id);
      for (const region of regions) {
        load.set(region, (load.get(region) ?? 0) + sets / regions.length);
        if (sessions < 2) recentLoad.set(region, (recentLoad.get(region) ?? 0) + sets / regions.length);
      }
    }
    for (const id of seen) repetitions.set(id, (repetitions.get(id) ?? 0) + 1);
    if (counted && ++sessions === 6) break;
  }
  const average = [...load.values()].reduce((sum, value) => sum + value, 0) / (load.size || 1);
  const levels = {beginner:0, intermediate:1, advanced:2};
  const candidates = catalog.filter(exercise =>
    (!preferences.difficulty || exercise.difficulty === preferences.difficulty) &&
    (preferences.equipment === undefined || exercise.equipment.every(item =>
      item === 'Собственный вес' || preferences.equipment!.includes(item))));
  // Lower scores favor less-used regions and exercises, with beginner exercises
  // first among otherwise equal candidates. Goals have their own reserved slots.
  const score = (exercise: Exercise) => {
    const regions = exercise.regions;
    const regional = regions.reduce((sum, region) =>
      sum + (load.get(region) ?? 0) + 2 * (recentLoad.get(region) ?? 0), 0) / (regions.length || 1);
    return regional + 2 * (repetitions.get(exercise.id) ?? 0) + levels[exercise.difficulty] * 0.25;
  };
  const ranked = candidates.sort((a,b) => score(a)-score(b) || a.name.localeCompare(b.name,'ru') || a.id-b.id);
  const targets = ranked.filter(exercise => exercise.regions.some(region => goals.includes(region)));
  const balance = ranked.filter(exercise =>
    !exercise.regions.some(region => goals.includes(region)) &&
    exercise.regions.some(region => (load.get(region) ?? 0) < average));
  const rows: {exercise: Exercise; reason: string}[] = [];
  let targetIndex = 0, balanceIndex = 0;
  while (targetIndex < targets.length || balanceIndex < balance.length) {
    for (let slot = 0; slot < 2 && targetIndex < targets.length; slot++) {
      const exercise = targets[targetIndex++];
      const repeated = repetitions.has(exercise.id);
      rows.push({exercise, reason: 'По твоей цели' + (sessions && !repeated ? ' · Для разнообразия упражнений' : '')});
    }
    if (balanceIndex < balance.length) {
      const exercise = balance[balanceIndex++];
      const region = [...exercise.regions].sort((a,b) => (load.get(a) ?? 0)-(load.get(b) ?? 0))[0];
      rows.push({exercise, reason: 'Для баланса нагрузки · ' + region});
    }
  }
  return rows;
}
