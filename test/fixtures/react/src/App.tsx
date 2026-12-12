import { useState, type ReactNode } from 'react';
import { EditZone } from './EditZone';

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function App() {
  const [n, setN] = useState(0);
  const [reversed, setReversed] = useState(false);
  const [contactsReversed, setContactsReversed] = useState(() => sessionStorage.getItem('contacts-reversed') === 'true');
  const contacts = contactsReversed ? ['Clara', 'Bob', 'Alice'] : ['Alice', 'Bob', 'Clara'];
  const keys = new URLSearchParams(location.search).get('keys');
  const identical = keys === 'index-with-parent-ids';
  return (
    <main>
      <h1>React fixture</h1>
      <Card title="Counter">
        <button data-testid="card-action" onClick={() => setN(n + 1)}>Clicked {n}</button>
      </Card>
      <EditZone />
      <section aria-label="Choices">
        {(reversed ? ['B', 'A'] : ['A', 'B']).map((choice, index) =>
          <button key={index} data-testid={`choice-${choice}`}>Choose {choice}</button>)}
        <button onClick={() => setReversed(!reversed)}>Reverse choices</button>
      </section>
      <section aria-label="Choices without IDs">
        {(reversed ? ['B', 'A'] : ['A', 'B']).map((choice, index) =>
          <button key={index}>Choose {choice}</button>)}
      </section>
      <section aria-label="Contacts">
        <button onClick={() => {
          sessionStorage.setItem('contacts-reversed', String(!contactsReversed));
          setContactsReversed(!contactsReversed);
        }}>Reverse contacts</button>
        <ul>
          {contacts.map((contact, index) =>
            <li key={keys === 'stable' ? contact : index} id={identical ? contact.toLowerCase() : undefined}>
              <button>{identical ? 'Message' : `Message ${contact}`}</button>
            </li>)}
        </ul>
      </section>
    </main>
  );
}
