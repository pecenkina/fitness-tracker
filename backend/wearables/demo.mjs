const rand = (min, max) => Math.round(min + Math.random() * (max - min));

export const demo = {
  title: 'Демо-данные',
  ready: () => true,
  authorizeUrl: (_state, redirect) => redirect + '?code=demo-code&state=' + _state,
  exchange: code => { if (code !== 'demo-code') throw Error('Invalid demo code'); return {access_token:'demo-token'}; },
  identify: (_token, userId) => 'demo-' + userId,
  revoke: async () => {},
  async pull(_token, _external, dates) {
    const rows = [];
    for (const date of dates) {
      rows.push(
        {metric: 'steps', local_date: date, measured_at: date + 'T12:00:00+07:00', value: rand(4000, 12000), external_id: date},
        {metric: 'calories_active', local_date: date, measured_at: date + 'T12:00:00+07:00', value: rand(200, 700), external_id: date},
        {metric: 'calories_total', local_date: date, measured_at: date + 'T12:00:00+07:00', value: rand(1800, 2800), external_id: date},
        {metric: 'active_minutes', local_date: date, measured_at: date + 'T12:00:00+07:00', value: rand(30, 120), external_id: date},
        {metric: 'heart_rate_min', local_date: date, measured_at: date + 'T06:00:00+07:00', value: rand(50, 65), external_id: date + '-min'},
        {metric: 'heart_rate_avg', local_date: date, measured_at: date + 'T12:00:00+07:00', value: rand(70, 90), external_id: date + '-avg'},
        {metric: 'heart_rate_max', local_date: date, measured_at: date + 'T18:00:00+07:00', value: rand(130, 170), external_id: date + '-max'},
        {metric: 'sleep_minutes', local_date: date, measured_at: date + 'T08:00:00+07:00', value: rand(360, 540), external_id: date},
        {metric: 'sleep_score', local_date: date, measured_at: date + 'T08:00:00+07:00', value: rand(60, 95), external_id: date}
      );
    }
    return rows;
  }
};
