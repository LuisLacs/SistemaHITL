import { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import axios from 'axios';
import '../styles/scientific-ui.css';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';

export default function Register() {
  const navigate = useNavigate();
  const [nombre, setNombre] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(false);

  const handleRegistro = async (e) => {
    e.preventDefault();
    setError('');
    setCargando(true);

    try {
      const res = await axios.post(`${BASE_URL}/api/auth/register`, {
        nombre: nombre.trim(),
        email: email.trim().toLowerCase(),
        password
      });

      if (res.data?.token) {
        localStorage.setItem('token', res.data.token);
        localStorage.setItem('expertId', res.data.user?.id || email.trim().toLowerCase());
        localStorage.setItem('expertEmail', email.trim().toLowerCase());
        localStorage.setItem('expertName', nombre.trim());
        navigate('/anotador', { replace: true });
      } else {
        navigate('/login', { replace: true });
      }
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo completar el registro del evaluador.');
    } finally {
      setCargando(false);
    }
  };

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'var(--bg-app)',
      padding: '20px'
    }}>
      <div style={{
        width: '100%',
        maxWidth: '400px',
        backgroundColor: 'var(--bg-surface)',
        border: '1px solid var(--border-color)',
        borderRadius: '8px',
        padding: '28px',
        boxShadow: 'var(--shadow-sm)'
      }}>
        <div style={{ marginBottom: '20px', textAlign: 'center' }}>
          <span style={{ fontSize: '11px', fontWeight: '700', letterSpacing: '0.06em', color: 'var(--accent-primary)', textTransform: 'uppercase' }}>
            CIDESI • Estación Termográfica HITL
          </span>
          <h1 style={{ margin: '6px 0 4px 0', fontSize: '18px', color: 'var(--text-primary)' }}>
            Registro de Evaluador
          </h1>
          <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-secondary)' }}>
            Alta de cuenta individual para trazabilidad y pruebas de usabilidad
          </p>
        </div>

        <form onSubmit={handleRegistro} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: '500', color: 'var(--text-secondary)', marginBottom: '4px' }}>
              Nombre Completo del Evaluador
            </label>
            <input
              type="text"
              required
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              placeholder="Ej. Dr. Ángel Iván García"
              className="input-field"
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: '500', color: 'var(--text-secondary)', marginBottom: '4px' }}>
              Correo Electrónico
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="evaluador@cidesi.edu.mx"
              className="input-field"
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: '500', color: 'var(--text-secondary)', marginBottom: '4px' }}>
              Contraseña
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mínimo 6 caracteres"
              className="input-field"
            />
          </div>

          {error && (
            <div style={{
              padding: '8px 10px',
              backgroundColor: 'rgba(239, 68, 68, 0.1)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              borderRadius: '6px',
              fontSize: '12px',
              color: '#ef4444'
            }}>
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={cargando}
            className="btn btn-primary"
            style={{ width: '100%', height: '38px', fontSize: '13px', marginTop: '4px' }}
          >
            {cargando ? 'Registrando cuenta...' : 'Crear Cuenta y Acceder'}
          </button>
        </form>

        <div style={{ marginTop: '16px', textAlign: 'center', fontSize: '12px', color: 'var(--text-secondary)' }}>
          ¿Ya tienes cuenta asignada?{' '}
          <Link to="/login" style={{ color: 'var(--accent-primary)', fontWeight: '600', textDecoration: 'none' }}>
            Iniciar sesión
          </Link>
        </div>
      </div>
    </div>
  );
}