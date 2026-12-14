import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {journal} from './fixture.mjs';

test('Journal in Chromium',async t => {
  const {db,origin} = await journal(t);
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(() => browser.close());

  async function register(page,email,complete=true) {
    await page.getByRole('button',{name:'Создать аккаунт'}).click();
    await page.getByLabel('Электронная почта').fill(email);
    await page.getByLabel('Пароль',{exact:true}).fill('Browser fixture 42');
    await page.getByLabel(/Запомнить/).check();
    await page.getByRole('button',{name:'Зарегистрироваться'}).click();
    await page.getByRole('heading',{name:email}).waitFor();
    if (complete) {
      await fillProfile(page);
      await page.getByRole('button',{name:'Сохранить изменения'}).click();
      await page.getByRole('heading',{name:'Обзор',exact:true}).waitFor();
      await page.getByRole('button',{name:'Профиль',exact:true}).click();
    }
  }
  async function fillProfile(page) {
    await page.getByLabel('Имя',{exact:true}).fill('Алексей');
    await page.getByLabel('Вес, кг',{exact:true}).fill('75');
    await page.getByLabel('Рост, см',{exact:true}).fill('180');
    await page.getByLabel('Дата рождения').fill('1999-03-14');
    await page.getByRole('combobox',{name:/^Пол/}).selectOption('Мужской');
    await page.getByLabel('Ноги',{exact:true}).check();
    await page.getByLabel('Спина',{exact:true}).check();
  }
  async function pageFor(t) {
    const page = await browser.newPage();
    t.after(() => page.close());
    page.setDefaultTimeout(5000);
    await page.goto(origin);
    return page;
  }
  await t.test('Required setup survives reload; saved profile stays editable',async t => {
    const page = await pageFor(t);
    await register(page,'onboarding@example.test',false);
    await page.reload();
    await page.getByLabel('Имя',{exact:true}).waitFor();
    assert.equal(await page.getByRole('navigation').count(),0);
    await fillProfile(page);
    const save = page.getByRole('button',{name:'Сохранить изменения'});
    await page.getByLabel('Ноги',{exact:true}).uncheck();
    await page.getByLabel('Спина',{exact:true}).uncheck();
    await save.click();
    await page.getByRole('alert').getByText(/хотя бы одну/).waitFor();
    await page.getByLabel('Ноги',{exact:true}).check();
    await page.getByLabel('Спина',{exact:true}).check();
    await save.click();
    await page.getByRole('heading',{name:'Обзор',exact:true}).waitFor();
    await page.reload();
    await page.getByRole('heading',{name:'Обзор',exact:true}).waitFor();
    await page.getByRole('button',{name:'Профиль',exact:true}).click();
    assert.equal(await page.getByLabel('Ноги',{exact:true}).isChecked(),true);
    assert.equal(await page.getByLabel('Спина',{exact:true}).isChecked(),true);
    await page.getByLabel('Имя',{exact:true}).fill('Александр');
    await save.click();
    await page.getByRole('heading',{name:'Александр',exact:true}).waitFor();
  });

  await t.test('Profile credential form updates remembered email and clears passwords',async t=>{
    const page=await pageFor(t);
    await register(page,'settings@example.test');
    const form=page.getByRole('form',{name:'Настройки аккаунта'});
    await form.getByLabel('Email',{exact:true}).fill('updated-settings@example.test');
    await form.getByLabel('Текущий пароль').fill('wrong');
    await form.getByRole('button',{name:'Сохранить данные аккаунта'}).click();
    await form.getByRole('alert').getByText('Текущий пароль неверен.').waitFor();
    assert.equal(await form.getByLabel('Текущий пароль').inputValue(),'');
    await form.getByLabel('Текущий пароль').fill('Browser fixture 42');
    await form.getByLabel('Новый пароль',{exact:true}).fill('Updated password 42');
    await form.getByLabel('Повторите новый пароль').fill('Updated password 42');
    await form.getByRole('button',{name:'Сохранить данные аккаунта'}).click();
    await form.getByRole('status').getByText(/Данные аккаунта сохранены/).waitFor();
    await page.getByRole('heading',{name:'updated-settings@example.test',exact:true}).waitFor();
    assert.equal(await form.getByLabel('Новый пароль',{exact:true}).inputValue(),'');
    await page.getByRole('button',{name:'Сменить аккаунт',exact:true}).click();
    await page.getByRole('button',{name:'updated-settings@example.test',exact:true}).click();
    await page.getByRole('button',{name:'Профиль',exact:true}).click();
    await page.getByRole('heading',{name:'updated-settings@example.test',exact:true}).waitFor();
  });

  await t.test('Recommendations honor equipment when creating a plan',async t=>{
    const page=await pageFor(t);
    await register(page,'recommendations@example.test');
    await page.getByRole('button',{name:'Рекомендации',exact:true}).click();
    await page.getByRole('article').first().waitFor();
    await page.getByText('Доступное оборудование',{exact:true}).click();
    await page.getByLabel('Учитывать доступное оборудование').check();
    const cards=page.getByRole('article');
    const names=await cards.locator('h3').allTextContents();
    assert.ok(names.length>0);
    const {rows}=await db.query("SELECT name,equipment FROM exercises WHERE name=ANY($1::text[])",[names]);
    assert.ok(rows.every(row=>row.equipment.every(item=>item==='Собственный вес')));
    await cards.first().getByRole('button',{name:'+ В план',exact:true}).click();
    await page.getByRole('button',{name:'Создать план',exact:true}).click();
    await page.getByRole('heading',{name:'Новый план',exact:true}).waitFor();
    assert.equal(await page.getByRole('combobox').first().inputValue(),names[0]);
  });

  await t.test('Reload, switch remembered accounts, logout',async t => {
    const page = await pageFor(t);
    const button = name => page.getByRole('button',{name,exact:true});
    await register(page,'first@example.test');
    await page.reload();
    await button('Профиль').click();
    await page.getByRole('heading',{name:'first@example.test'}).waitFor();
    await button('Сменить аккаунт').click();
    await register(page,'second@example.test');
    await button('Сменить аккаунт').click();
    await button('first@example.test').click();
    await button('Профиль').click();
    await page.getByRole('heading',{name:'first@example.test'}).waitFor();
    await button('Выйти').click();
    await button('second@example.test').waitFor();
    assert.equal(await button('first@example.test').count(),0);
  });

  await t.test('Editor, completed volume and starting an independent workout from a plan',async t => {
    const page = await pageFor(t);
    const button = name => page.getByRole('button',{name,exact:true});
    await register(page,'athlete@example.test');
    await button('Обзор').click();
    await button('+ Добавить тренировку').click();
    await page.getByLabel('Название',{exact:true}).fill('Контроль объёма');
    const picker = page.getByRole('combobox');
    await picker.fill('Жим штанги лёжа');
    await page.getByRole('option',{name:'Жим штанги лёжа',exact:true}).click();
    await page.getByLabel('Вес, кг — подход 1').fill('20');
    await page.getByLabel('Повторы — подход 1').fill('8');
    await button('+ Подход').click();
    await page.getByLabel('Вес, кг — подход 2').fill('30');
    await page.getByLabel('Повторы — подход 2').fill('7');
    await button('+ Подход').click();
    assert.equal(await page.getByLabel('Вес, кг — подход 3').inputValue(),'30');
    assert.equal(await page.getByLabel('Повторы — подход 3').inputValue(),'7');
    await page.getByLabel('Выполнен подход 1').check();
    assert.equal(await page.getByLabel('Выполнен подход 2').isChecked(),false);
    await button('Отметить все подходы выполненными').click();
    assert.equal(await page.locator('.set :checked').count(),3);
    await page.getByLabel('Выполнен подход 3').uncheck();
    await button('+ Упражнение').click();
    const secondName = await picker.last().inputValue();
    await button('↑ Выше').last().click();
    assert.equal(await picker.first().inputValue(),secondName);
    await page.getByLabel('Также сохранить как план').check();
    await button('Завершить и сохранить').click();
    await page.getByRole('heading',{name:'Журнал тренировок',exact:true}).waitFor();
    await button('Поделиться тренировкой').click();
    const link = await page.getByLabel(/Ссылка на тренировку/).inputValue();
    assert.equal(new URL(link).origin,origin);
    const recipient = await pageFor(t);
    await register(recipient,'recipient@example.test');
    await recipient.reload();
    await recipient.getByRole('heading',{name:'Обзор',exact:true}).waitFor();
    for (const notice of ['Тренировка добавлена в календарь.','Эту тренировку вы уже добавляли.']) {
      await recipient.goto(link);
      await recipient.getByText(notice,{exact:true}).waitFor();
    }
    await button('Обзор').click();
    const volume = page.locator('.tile').filter({hasText:'Общий объём'});
    await volume.getByText('370 кг',{exact:true}).waitFor();
    await page.getByLabel('Период аналитики').selectOption('custom');
    await page.getByLabel('Начало периода').fill('2000-01-01');
    await page.getByLabel('Конец периода').fill('2000-01-02');
    await volume.getByText('—',{exact:true}).waitFor();
    await page.getByLabel('Период аналитики').selectOption('month');
    await volume.getByText('370 кг',{exact:true}).waitFor();
    await button('Упражнения').click();
    const card=page.getByRole('article').filter({has:page.getByRole('heading',{name:'Жим штанги лёжа',exact:true})});
    await card.getByRole('button',{name:'История результатов'}).click();
    const exerciseHistory=page.getByRole('region',{name:'История результатов упражнения'});
    await exerciseHistory.getByText('Подходов — 2 · Повторений — 15').waitFor();
    await page.getByLabel('История по дату').fill('2000-01-01');
    await exerciseHistory.getByText('За этот период выполненных подходов нет.').waitFor();
    await button('За всё время').click();
    await exerciseHistory.getByText('Подходов — 2 · Повторений — 15').waitFor();
    await button('← В каталог').click();
    await button('Мои планы').click();
    await button('Начать тренировку').click();
    assert.equal(await picker.first().inputValue(),secondName);
    assert.equal(await page.locator('.set :checked').count(),0);
    await page.getByLabel('Название',{exact:true}).fill('Из плана');
    await button('Отметить все подходы выполненными').click();
    await button('Завершить и сохранить').click();
    await page.getByRole('heading',{name:'Журнал тренировок',exact:true}).waitFor();
    await button('Мои планы').click();
    await page.getByRole('heading',{name:'Контроль объёма'}).waitFor();
    assert.equal(await page.getByRole('heading',{name:'Из плана'}).count(),0);
  });

  await t.test('Catalog labels published custom exercises',async t => {
    await db.query("INSERT INTO exercises(name,difficulty,source,source_key) VALUES('Тест каталога','beginner','custom','browser-fixture')");
    const page = await pageFor(t);
    await register(page,'reader@example.test');
    await page.getByRole('button',{name:'Упражнения',exact:true}).click();
    const card = page.getByRole('article').filter({has:page.getByRole('heading',{name:'Тест каталога'})});
    await card.getByText('Пользовательское',{exact:true}).waitFor();
    const builtIn = page.getByRole('article').filter({has:page.getByRole('heading',{name:'Жим штанги лёжа',exact:true})});
    await builtIn.waitFor();
    assert.equal(await builtIn.getByText('Пользовательское').count(),0);
  });
});
