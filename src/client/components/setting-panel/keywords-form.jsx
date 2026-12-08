import { AutoComplete, Button, Checkbox, Form, Input, Select } from 'antd'
import { useState } from 'react'
import { ArrowDownOutlined, ArrowUpOutlined, MinusCircleOutlined, PlusOutlined } from '@ant-design/icons'
import { keywordColors } from '../../common/setting-options'
import { validateKeywordRules } from '../../common/keyword-rules.js'

const e = window.translate

export default function KeywordForm ({ formData, submit, themeConfig }) {
  const [error, setError] = useState('')
  const colors = keywordColors.map(color => ({
    value: color,
    label: <span><span className='color-picker-choose iblock' title={color} style={{ backgroundColor: themeConfig[color] }} /> {color}</span>
  }))
  return (
    <Form
      initialValues={formData}
      onValuesChange={(_, { keywords = [] }) => {
        try {
          validateKeywordRules(keywords)
          setError('')
          submit({ keywords })
        } catch (err) { setError(err.message) }
      }}
    >
      <div>规则按从上到下优先匹配；颜色可输入 #RRGGBB。</div>
      {error && <div role='alert' style={{ color: '#ff6060' }}>{error}</div>}
      <Form.List name='keywords'>
        {(fields, { add, remove, move }) => (
          <>
            {fields.map(({ key, name }, index) => (
              <div key={key} className='settings-keyword-rule'>
                <Form.Item name={[name, 'mobaStandard']} valuePropName='checked' hidden><Checkbox /></Form.Item>
                <Form.Item name={[name, 'mobaFilename']} valuePropName='checked' hidden><Checkbox /></Form.Item>
                <Form.Item name={[name, 'underline']} valuePropName='checked' hidden><Checkbox /></Form.Item>
                <div className='settings-keyword'>
                  <Form.Item name={[name, 'color']} noStyle>
                    <AutoComplete aria-label={e('color')} options={colors} placeholder='#RRGGBB' style={{ width: 130 }} />
                  </Form.Item>
                  <Form.Item name={[name, 'keyword']}>
                    <Input aria-label={e('keyword')} maxLength={256} />
                  </Form.Item>
                  <Button aria-label='上移规则' disabled={index === 0} icon={<ArrowUpOutlined />} onClick={() => move(name, name - 1)} />
                  <Button aria-label='下移规则' disabled={index === fields.length - 1} icon={<ArrowDownOutlined />} onClick={() => move(name, name + 1)} />
                  <Button aria-label={e('del')} icon={<MinusCircleOutlined />} onClick={() => remove(name)} />
                </div>
                <div className='settings-keyword-options'>
                  <Form.Item name={[name, 'mode']} initialValue='regex' noStyle>
                    <Select aria-label='匹配方式' style={{ width: 115 }} options={[{ value: 'literal', label: '普通文本' }, { value: 'regex', label: '正则表达式' }]} />
                  </Form.Item>
                  <Form.Item name={[name, 'caseSensitive']} valuePropName='checked' noStyle><Checkbox>区分大小写</Checkbox></Form.Item>
                  <Form.Item name={[name, 'wholeWord']} valuePropName='checked' noStyle><Checkbox>完整单词</Checkbox></Form.Item>
                  <Form.Item name={[name, 'enabled']} valuePropName='checked' initialValue noStyle><Checkbox>启用</Checkbox></Form.Item>
                </div>
              </div>
            ))}
            <Button
              className='mg1t' type='dashed' icon={<PlusOutlined />}
              disabled={fields.length >= 100}
              onClick={() => add({ color: 'red', keyword: '', mode: 'literal', enabled: true })}
            >
              {e('keyword')}
            </Button>
          </>
        )}
      </Form.List>
    </Form>
  )
}
